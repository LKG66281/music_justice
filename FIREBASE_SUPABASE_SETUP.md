# Firebase & Supabase Architecture & Setup Guide

Complete blueprint for recreating this application's backend, auth, security rules, database schemas, and client/server wiring in a brand-new Firebase project and Supabase project.

> **Security Notice**: All secrets, API keys, OAuth client IDs, app IDs, project IDs, and URLs are intentionally redacted or replaced with placeholders (`<...>`). Never commit `.env` or `firebase-applet-config.json` to public repositories.

---

## 1. Responsibility Split

The system splits persistence across **three layers** based on real-time multi-user requirements, Relational/SQL search needs, and quota efficiency:

| Layer | What Lives Here | Why |
| :--- | :--- | :--- |
| **Firebase (Auth + Firestore)** | • Google Sign-In identity<br>• User profiles (`/users/{uid}`)<br>• Case-insensitive handle locks (`/usernames/{usernameLower}`)<br>• Friend invite directory (`/userDirectory/{uid}`)<br>• Privacy & EQ settings (`/userPreferences/{uid}`)<br>• 16-category taste vector (`/tasteProfiles/{uid}`)<br>• Personal playlists, liked tracks, listening events (`/users/{uid}/*`)<br>• Private chat groups, invites, messages (`/chatGroups/*`, `/groupInvites/*`)<br>• Synced Group Listening Rooms & Public Live Rooms (`/chatGroups/{gid}/rooms/*`, `/liveRooms/*`)<br>• Read-only admin analytics docs (`/analytics/{docId}`) | Real-time `onSnapshot` listeners, transactional username locks, optimistic room playback sync, and fine-grained RBAC/ownership enforcement directly via `firestore.rules`. |
| **Supabase (PostgreSQL + PostgREST)** | • Global shared music catalog (`public.songs`, keyed by 11-char YouTube `video_id` with `pg_trgm` + GIN tag indexes)<br>• Shared community/curated playlists (`public.playlists`) & ordered track links (`public.playlist_items`)<br>• Per-user custom display aliases for shared playlists (`public.user_playlists`)<br>• Daily UTC YouTube Data API quota ledger (`public.youtube_quota_logs`)<br>• Catalog deduplication/merge audit logs (`public.catalog_maintenance_logs`) | Relational joins, normalized deduplication (`video_id` PK + composite `(playlist_id, song_video_id)` PK), trigram fuzzy search (`pg_trgm`), array tag containment (`@>`), and server-side atomic quota/dedupe RPCs. Accessed **strictly by Express** (`server/providers/*`), never directly from browser code. |
| **Browser `localStorage` & Server Disk** | • Guest-mode playlists, likes, history, taste profile, track metadata cache (`sona_local_*`, `sona_track_meta_cache_v1`, `sona_taste_profile_v1`)<br>• Client/server YouTube metadata caches (`justice_yt_music_*`, `.cache/youtube-music-cache.json`)<br>• PWA Workbox precache & font caches<br>• Unread group chat markers (`justice_group_seen_v1:<uid>`)<br>• Analytics telemetry aggregate store (`.data/analytics.json`) | Instant offline/guest usability, aggressive zero-quota cache hits before hitting YouTube API, and lightweight server telemetry. |

---

## 2. Firebase Setup

### 2.1 Authentication Providers & OAuth Settings

- **Enabled Provider**: **Google (`GoogleAuthProvider`) only**.
  - Configured in `src/lib/firebase.ts` with `googleProvider.setCustomParameters({ prompt: 'select_account' })`.
  - Sign-in uses `signInWithPopup(auth, googleProvider)` in `src/context/AuthContext.tsx` (avoiding full-page redirects inside embedded preview iframes).
  - Email/Password, Anonymous, Phone, and Custom Token auth are **not** used.
- **Email Verification Requirement**:
  - `firestore.rules` enforces `request.auth.token.email_verified == true` (`isVerified()`) on almost every collection/write. Google OAuth accounts satisfy this automatically.
- **Authorized Domains** (Firebase Console → **Authentication → Settings → Authorized domains**):
  - `localhost` (local development)
  - `<YOUR_PRODUCTION_DOMAIN>` (e.g., Render `*.onrender.com`, Cloud Run `*.run.app`, or custom domain)
  - `<YOUR_FIREBASE_PROJECT_ID>.firebaseapp.com` (default)
- **Google Cloud Console OAuth Consent Screen**:
  - Ensure your Web OAuth Client ID has authorized JavaScript origins & redirect URIs matching your Firebase `authDomain` (`https://<YOUR_FIREBASE_PROJECT_ID>.firebaseapp.com/__/auth/handler`).

---

### 2.2 Firestore Database Configuration & Collection Tree

- **Database ID**: Uses a **named Firestore Native database** configured via `firestoreDatabaseId` in `firebase-applet-config.json` or `VITE_FIREBASE_DATABASE_ID` / `FIREBASE_DATABASE_ID` (defaults to `'(default)'` on the client if omitted, though server token verification in `server/lib/firebaseVerify.ts` expects the configured database ID).
- **Edition & Region**: Provisioned in **Firestore Native mode** (AI Studio apps commonly provision named Enterprise/Native databases in `nam5` or `us-central1`; if you recreate in **Standard Edition**, you must also deploy the composite indexes in Section 2.4).
- **No Firebase Storage / No Cloud Functions**:
  - `storage.rules` is **not used**; Firebase Storage is unused. Avatars come from Google `photoURL` or compact strings/data URLs (`<= 35,000` chars) stored directly on `/users/{uid}` and `/userDirectory/{uid}`.
  - Cloud Functions (`functions/`) are **not used**. All backend routes live in Express (`server.ts` / `server/routes/*`).

#### Complete Collection & Subcollection Tree (with Types & Example Shapes)

Source of truth: `/firebase-blueprint.json` + `/firestore.rules`.

##### 1. `/users/{userId}`
Private owner-isolated profile (readable by owner or `admin`/`lkg` analytics accounts; no email/phone PII).
- `uid`: `string` (1–128 chars, `^[a-zA-Z0-9_\-]+$`, must match `userId`)
- `displayName`: `string` (1–60 chars)
- `username`: `string` (3–30 chars, `^[a-zA-Z0-9_]+$`)
- `usernameLower`: `string` (3–30 chars, `^[a-z0-9_]+$`, must equal `username.lower()`)
- `bio`: `string` (0–240 chars)
- `avatarUrl` *(optional)*: `string` (0–35,000 chars)
- `favoriteArtists`: `string[]` (max 10 items; each string `<= 128` chars)
- `musicInterests`: `string[]` (max 12 items; each string `<= 128` chars)
- `createdAt`: `timestamp` (`serverTimestamp()`)
- `updatedAt`: `timestamp` (`serverTimestamp()`)

```json
{
  "uid": "u_9abc123def",
  "displayName": "Avery Chen",
  "username": "AveryBeats",
  "usernameLower": "averybeats",
  "bio": "Late-night lofi and drift phonk.",
  "avatarUrl": "https://lh3.googleusercontent.com/...",
  "favoriteArtists": ["DVRST", "Nujabes"],
  "musicInterests": ["phonk", "lofi", "ambient"],
  "createdAt": "<Firestore Timestamp>",
  "updatedAt": "<Firestore Timestamp>"
}
```

##### 2. `/users/{userId}/playlists/{playlistId}`
Owner-only playlists storing bounded track ID references.
- `id`: `string` (1–128 chars, matches `playlistId`)
- `ownerId`: `string` (matches `userId`)
- `title`: `string` (1–80 chars)
- `description`: `string` (0–300 chars)
- `isPublic`: `boolean`
- `source`: `'user' | 'ai_draft' | 'shared'`
- `trackIds`: `string[]` (max 100 track IDs, e.g. `"youtube_<videoId>"` or `"audius_<id>"`)
- `createdAt`: `timestamp`
- `updatedAt`: `timestamp`

```json
{
  "id": "default_phonk",
  "ownerId": "u_9abc123def",
  "title": "Phonk",
  "description": "High-energy drift phonk, cowbells, and heavy bass.",
  "isPublic": false,
  "source": "user",
  "trackIds": ["youtube_dQw4w9WgXcQ"],
  "createdAt": "<Firestore Timestamp>",
  "updatedAt": "<Firestore Timestamp>"
}
```

##### 3. `/users/{userId}/likedTracks/{trackId}`
Owner-only favourite tracks (immutable once created; delete to unlike).
- `trackId`: `string` (1–128 chars, matches `trackId` doc ID)
- `providerId`: `string` (1–64 chars, e.g. `'youtube'`, `'audius'`, `'jamendo'`, `'archive'`, `'radio'`)
- `providerTrackId` *(optional)*: `string` (1–160 chars)
- `userId`: `string` (matches `userId`)
- `title`: `string` (1–160 chars)
- `artist`: `string` (1–120 chars)
- `artworkUrl` *(optional)*: `string` (<= 600 chars)
- `durationSec` *(optional)*: `number` (`0..86400`)
- `genre`: `string` (<= 60 chars)
- `mood`: `string` (<= 40 chars)
- `createdAt`: `timestamp`

```json
{
  "trackId": "youtube_abc123XYZ00",
  "providerId": "youtube",
  "providerTrackId": "abc123XYZ00",
  "userId": "u_9abc123def",
  "title": "Midnight Drift",
  "artist": "Kordhell",
  "artworkUrl": "https://i.ytimg.com/vi/abc123XYZ00/hqdefault.jpg",
  "durationSec": 184,
  "genre": "phonk",
  "mood": "energetic",
  "createdAt": "<Firestore Timestamp>"
}
```

##### 4. `/users/{userId}/listeningEvents/{eventId}`
Append-only owner listening events (no updates allowed).
- `id`: `string` (1–128 chars, matches `eventId`)
- `userId`: `string` (matches `userId`)
- `providerId`: `string` (1–64 chars)
- `trackId`: `string` (1–160 chars)
- `eventType`: `'track_started' | 'track_completed' | 'track_skipped' | 'track_replayed' | 'track_liked' | 'track_disliked' | 'playlist_added' | 'playlist_removed' | 'search_performed'`
- `progressSec` *(optional)*: `number` (`0..86400`)
- `durationSec` *(optional)*: `number` (`0..86400`)
- `genre` *(optional)*: `string` (`<= 60`)
- `artist` *(optional)*: `string` (`<= 120`)
- `mood` *(optional)*: `string` (`<= 40`)
- `query` *(optional)*: `string` (`<= 160`)
- `playlistTitle` *(optional)*: `string` (`<= 80`)
- `trackTitle` *(optional)*: `string` (`<= 160`)
- `timestamp`: `timestamp`

##### 5. `/usernames/{usernameLower}`
Case-insensitive unique handle reservation lock (`allow list: if false` prevents scraping).
- `uid`: `string` (matches `request.auth.uid`)
- `createdAt`: `timestamp`

```json
{
  "uid": "u_9abc123def",
  "createdAt": "<Firestore Timestamp>"
}
```

##### 6. `/userDirectory/{userId}`
Non-PII directory readable by any verified user for group invite search.
- `uid`: `string` (matches `userId`)
- `username`: `string` (3–30 chars)
- `usernameLower` *(optional)*: `string` (3–30 lowercase chars)
- `displayName`: `string` (1–60 chars)
- `avatarUrl` *(optional)*: `string` (`<= 35000`)
- `allowGroupInvites`: `boolean`
- `updatedAt`: `timestamp`

##### 7. `/userPreferences/{userId}`
Owner-isolated privacy and EQ preset preferences (`allow list: if false`).
- `userId`: `string` (matches `userId`)
- `shareActivity`: `boolean`
- `shareRecentlyPlayed`: `boolean`
- `showOnlineStatus`: `boolean`
- `allowGroupInvites`: `boolean`
- `publicProfile`: `boolean`
- `eqPreset`: `'flat' | 'warm' | 'bass_boost' | 'vocal' | 'late_night' | 'bright'`
- `updatedAt`: `timestamp`

##### 8. `/tasteProfiles/{userId}`
Owner-isolated fixed 16-category taste vector (`allow list: if false`).
- `userId`: `string` (matches `userId`)
- `totalSignals`: `number` (`0..100000`)
- `scores`: `map` with **all and only** these 16 numeric keys (each `0..500`):
  - `romantic`, `phonk`, `funk`, `sad`, `hip_hop`, `rap`, `pop`, `rock`, `lofi`, `english`, `hindi`, `movie`, `bhakti`, `ambient`, `workout`, `live_radio`
- `updatedAt`: `timestamp`

##### 9. `/groupInvites/{inviteId}`
Deterministic document ID: `${groupId}_${toUid}`.
- `id`: `string` (must equal `groupId + '_' + toUid`)
- `groupId`: `string`
- `groupName`: `string` (1–60)
- `fromUid`: `string`
- `fromUsername`: `string` (3–30)
- `fromDisplayName`: `string` (1–60)
- `toUid`: `string`
- `toUsername`: `string` (3–30)
- `role`: `'admin' | 'member'`
- `permissions`: `{ canInvite: boolean, canManageRooms: boolean, canRemoveMembers: boolean }`
- `status`: `'pending' | 'accepted' | 'declined'`
- `createdAt`: `timestamp`
- `updatedAt`: `timestamp`

##### 10. `/chatGroups/{groupId}`
Private member-only chat group (max 50 members).
- `id`: `string` (matches `groupId`)
- `name`: `string` (1–60)
- `description`: `string` (0–200)
- `ownerId`: `string`
- `memberIds`: `string[]` (1–50 UIDs)
- `memberUsernames`: `map<uid, username>` (max 50 entries)
- `memberRoles` *(optional)*: `map<uid, 'admin' | 'member'>` (max 50)
- `memberPermissions` *(optional)*: `map<uid, { canInvite, canManageRooms, canRemoveMembers }>` (max 50)
- `lastMessageText` *(optional)*: `string` (`<= 160`)
- `lastMessageAt` *(optional)*: `timestamp`
- `createdAt`: `timestamp`
- `updatedAt`: `timestamp`

##### 11. `/chatGroups/{groupId}/messages/{messageId}`
Immutable messages inside a private group (requires membership on parent group).
- `id`: `string` (matches `messageId`)
- `groupId`: `string` (matches `groupId`)
- `senderId`: `string` (matches `request.auth.uid`)
- `senderName`: `string` (1–60)
- `senderUsername`: `string` (3–30)
- `text`: `string` (0–1000; must be `>= 1` char unless `sharedTrack` is present)
- `sharedTrack` *(optional)*: `SharedTrackPayload` map
- `createdAt`: `timestamp`

##### 12. `/chatGroups/{groupId}/rooms/{roomId}`
Two synchronized private rooms per group: `roomId` is strictly `'room_1'` (`slot: 1`) or `'room_2'` (`slot: 2`).
- `id`: `'room_1' | 'room_2'`
- `groupId`: `string`
- `slot`: `number` (`1` for `room_1`, `2` for `room_2`)
- `name`: `string` (1–60)
- `currentTrack` *(optional)*: `SharedTrackPayload | null`
- `isPlaying`: `boolean`
- `positionSec`: `number` (`0..86400`)
- `startedAt` *(optional)*: `timestamp | null`
- `queue`: `SharedTrackPayload[]` (max 25 items)
- `activeListeners` *(optional)*: `map<uid, { uid, username, displayName, lastSeenMs }>` (max 50)
- `hostId`: `string`
- `hostUsername`: `string`
- `updatedBy`: `string` (matches `request.auth.uid`)
- `updatedByUsername`: `string`
- `updatedAt`: `timestamp`

##### 13. `/liveRooms/{roomId}`
Public worldwide community rooms (`visibility: 'public'`, readable by anyone including guests).
- `id`: `string` (matches `roomId`, e.g. `live_<timestamp>_<rand>`)
- `title`: `string` (1–60)
- `description`: `string` (0–200)
- `visibility`: `'public'`
- `hostId`: `string`
- `hostName`: `string` (1–60)
- `hostUsername`: `string`
- `currentTrack` *(optional)*: `SharedTrackPayload | null`
- `isPlaying`: `boolean`
- `positionSec`: `number` (`0..86400`)
- `startedAt` *(optional)*: `timestamp | null`
- `queue`: `SharedTrackPayload[]` (max 25)
- `activeListeners` *(optional)*: `map<uid, { uid, username, displayName, lastSeenMs }>` (max 100)
- `updatedBy`: `string`
- `updatedByUsername`: `string`
- `createdAt`: `timestamp`
- `updatedAt`: `timestamp`

##### 14. `/liveRooms/{roomId}/messages/{messageId}`
Immutable public chat messages inside a `public` live room.
- Same shape as `GroupMessage`, using `roomId` instead of `groupId`.

##### 15. `/analytics/{docId}`
Read-only collection accessible only to `admin` and `lkg` usernames (`allow write: if false`).

**`SharedTrackPayload` Embedded Map Shape**:
- `id`: `string` (1–160)
- `title`: `string` (1–160)
- `artist`: `string` (1–120)
- `providerId`: `string` (1–64)
- `providerTrackId`: `string` (1–160)
- `availability`: `'full' | 'preview' | 'embed_only' | 'region_restricted' | 'unavailable' | 'local_synth_demo'`
- `durationSec`: `number` (`0..86400`)
- `artworkUrl` *(optional)*: `string` (`<= 600`)
- `streamUrl` *(optional)*: `string` (`<= 1000`)
- `isLive` *(optional)*: `boolean`
- `addedBy` *(optional)*: `string`
- `addedByUsername` *(optional)*: `string` (`3..30`, `^[a-zA-Z0-9_]+$`)

---

### 2.3 Complete `firestore.rules` (Verbatim)

Save as `/firestore.rules` in your Firebase project root:

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // Global default-deny safety net
    match /{document=**} {
      allow read, write: if false;
    }

    // --- Shared Primitives ---
    function isSignedIn() {
      return request.auth != null;
    }

    function isVerified() {
      return isSignedIn() && request.auth.token.email_verified == true;
    }

    function isOwner(userId) {
      return isVerified() && request.auth.uid == userId;
    }

    function isValidId(id) {
      return id is string && id.size() >= 1 && id.size() <= 128 && id.matches('^[a-zA-Z0-9_\\-]+$');
    }

    function isValidUsername(u) {
      return u is string && u.size() >= 3 && u.size() <= 30 && u.matches('^[a-zA-Z0-9_]+$');
    }

    function isValidDisplayUsername(u) {
      return u is string && u.size() >= 3 && u.size() <= 30 && u.matches('^[a-zA-Z0-9_]+$');
    }

    function isAnalyticsAdmin() {
      let userData = get(/databases/$(database)/documents/users/$(request.auth.uid)).data;
      return isVerified()
        && exists(/databases/$(database)/documents/users/$(request.auth.uid))
        && (
          ('usernameLower' in userData && userData.usernameLower in ['admin', 'lkg'])
          || ('username' in userData && userData.username is string && userData.username.lower() in ['admin', 'lkg'])
        );
    }

    function incoming() {
      return request.resource.data;
    }

    function existing() {
      return resource.data;
    }

    function isValidStringList(list, maxLen) {
      return list is list && list.size() <= maxLen && (list.size() == 0 || (list[0] is string && list[0].size() <= 128));
    }

    // --- Validation Blueprints (No existing()/diff() calls inside) ---
    function isValidUserProfile(data, expectedUid) {
      return data.keys().hasAll(['uid', 'displayName', 'username', 'usernameLower', 'bio', 'favoriteArtists', 'musicInterests', 'createdAt', 'updatedAt'])
        && data.keys().hasOnly(['uid', 'displayName', 'username', 'usernameLower', 'bio', 'avatarUrl', 'favoriteArtists', 'musicInterests', 'createdAt', 'updatedAt'])
        && data.uid is string && data.uid == expectedUid
        && data.displayName is string && data.displayName.size() >= 1 && data.displayName.size() <= 60
        && isValidDisplayUsername(data.username)
        && isValidUsername(data.usernameLower)
        && data.usernameLower == data.username.lower()
        && data.bio is string && data.bio.size() <= 240
        && (!('avatarUrl' in data) || (data.avatarUrl is string && data.avatarUrl.size() <= 35000))
        && isValidStringList(data.favoriteArtists, 10)
        && isValidStringList(data.musicInterests, 12)
        && data.createdAt is timestamp
        && data.updatedAt is timestamp;
    }

    function isValidUsernameReservation(data) {
      return data.keys().hasAll(['uid', 'createdAt'])
        && data.keys().hasOnly(['uid', 'createdAt'])
        && data.uid is string && data.uid == request.auth.uid && isValidId(data.uid)
        && data.createdAt is timestamp;
    }

    function isValidUserPreferences(data, expectedUid) {
      return data.keys().hasAll(['userId', 'shareActivity', 'shareRecentlyPlayed', 'showOnlineStatus', 'allowGroupInvites', 'publicProfile', 'eqPreset', 'updatedAt'])
        && data.keys().hasOnly(['userId', 'shareActivity', 'shareRecentlyPlayed', 'showOnlineStatus', 'allowGroupInvites', 'publicProfile', 'eqPreset', 'updatedAt'])
        && data.userId is string && data.userId == expectedUid
        && data.shareActivity is bool
        && data.shareRecentlyPlayed is bool
        && data.showOnlineStatus is bool
        && data.allowGroupInvites is bool
        && data.publicProfile is bool
        && data.eqPreset is string && data.eqPreset in ['flat', 'warm', 'bass_boost', 'vocal', 'late_night', 'bright']
        && data.updatedAt is timestamp;
    }

    function isValidPlaylist(data, expectedOwnerId, expectedId) {
      return data.keys().hasAll(['id', 'ownerId', 'title', 'description', 'isPublic', 'source', 'trackIds', 'createdAt', 'updatedAt'])
        && data.keys().hasOnly(['id', 'ownerId', 'title', 'description', 'isPublic', 'source', 'trackIds', 'createdAt', 'updatedAt'])
        && data.id is string && data.id == expectedId && isValidId(data.id)
        && data.ownerId is string && data.ownerId == expectedOwnerId
        && data.title is string && data.title.size() >= 1 && data.title.size() <= 80
        && data.description is string && data.description.size() <= 300
        && data.isPublic is bool
        && data.source is string && data.source in ['user', 'ai_draft', 'shared']
        && isValidStringList(data.trackIds, 100)
        && data.createdAt is timestamp
        && data.updatedAt is timestamp;
    }

    function isValidLikedTrack(data, expectedUserId, expectedTrackId) {
      return data.keys().hasAll(['trackId', 'providerId', 'userId', 'title', 'artist', 'genre', 'mood', 'createdAt'])
        && data.keys().hasOnly(['trackId', 'providerId', 'providerTrackId', 'userId', 'title', 'artist', 'artworkUrl', 'durationSec', 'genre', 'mood', 'createdAt'])
        && data.trackId is string && data.trackId == expectedTrackId && isValidId(data.trackId)
        && data.providerId is string && data.providerId.size() >= 1 && data.providerId.size() <= 64
        && (!('providerTrackId' in data) || (data.providerTrackId is string && data.providerTrackId.size() >= 1 && data.providerTrackId.size() <= 160))
        && data.userId is string && data.userId == expectedUserId
        && data.title is string && data.title.size() >= 1 && data.title.size() <= 160
        && data.artist is string && data.artist.size() >= 1 && data.artist.size() <= 120
        && (!('artworkUrl' in data) || (data.artworkUrl is string && data.artworkUrl.size() <= 600))
        && (!('durationSec' in data) || (data.durationSec is number && data.durationSec >= 0 && data.durationSec <= 86400))
        && data.genre is string && data.genre.size() <= 60
        && data.mood is string && data.mood.size() <= 40
        && data.createdAt is timestamp;
    }

    function isValidListeningEvent(data, expectedUserId, expectedEventId) {
      return data.keys().hasAll(['id', 'userId', 'providerId', 'trackId', 'eventType', 'timestamp'])
        && data.keys().hasOnly(['id', 'userId', 'providerId', 'trackId', 'eventType', 'progressSec', 'durationSec', 'genre', 'artist', 'mood', 'query', 'playlistTitle', 'trackTitle', 'timestamp'])
        && data.id is string && data.id == expectedEventId && isValidId(data.id)
        && data.userId is string && data.userId == expectedUserId
        && data.providerId is string && data.providerId.size() >= 1 && data.providerId.size() <= 64
        && data.trackId is string && data.trackId.size() >= 1 && data.trackId.size() <= 160
        && data.eventType is string && data.eventType in [
          'track_started',
          'track_completed',
          'track_skipped',
          'track_replayed',
          'track_liked',
          'track_disliked',
          'playlist_added',
          'playlist_removed',
          'search_performed'
        ]
        && (!('progressSec' in data) || (data.progressSec is number && data.progressSec >= 0 && data.progressSec <= 86400))
        && (!('durationSec' in data) || (data.durationSec is number && data.durationSec >= 0 && data.durationSec <= 86400))
        && (!('genre' in data) || (data.genre is string && data.genre.size() <= 60))
        && (!('artist' in data) || (data.artist is string && data.artist.size() <= 120))
        && (!('mood' in data) || (data.mood is string && data.mood.size() <= 40))
        && (!('query' in data) || (data.query is string && data.query.size() <= 160))
        && (!('playlistTitle' in data) || (data.playlistTitle is string && data.playlistTitle.size() <= 80))
        && (!('trackTitle' in data) || (data.trackTitle is string && data.trackTitle.size() <= 160))
        && data.timestamp is timestamp;
    }

    function isValidTasteScore(val) {
      return val is number && val >= 0 && val <= 500;
    }

    function isValidTasteProfile(data, expectedUid) {
      let expectedKeys = [
        'romantic', 'phonk', 'funk', 'sad', 'hip_hop',
        'rap', 'pop', 'rock', 'lofi', 'english',
        'hindi', 'movie', 'bhakti', 'ambient', 'workout', 'live_radio'
      ];
      return data.keys().hasAll(['userId', 'scores', 'totalSignals', 'updatedAt'])
        && data.keys().hasOnly(['userId', 'scores', 'totalSignals', 'updatedAt'])
        && data.userId is string && data.userId == expectedUid
        && data.totalSignals is number && data.totalSignals >= 0 && data.totalSignals <= 100000
        && data.scores is map
        && data.scores.keys().hasAll(expectedKeys)
        && data.scores.keys().hasOnly(expectedKeys)
        && isValidTasteScore(data.scores.romantic)
        && isValidTasteScore(data.scores.phonk)
        && isValidTasteScore(data.scores.funk)
        && isValidTasteScore(data.scores.sad)
        && isValidTasteScore(data.scores.hip_hop)
        && isValidTasteScore(data.scores.rap)
        && isValidTasteScore(data.scores.pop)
        && isValidTasteScore(data.scores.rock)
        && isValidTasteScore(data.scores.lofi)
        && isValidTasteScore(data.scores.english)
        && isValidTasteScore(data.scores.hindi)
        && isValidTasteScore(data.scores.movie)
        && isValidTasteScore(data.scores.bhakti)
        && isValidTasteScore(data.scores.ambient)
        && isValidTasteScore(data.scores.workout)
        && isValidTasteScore(data.scores.live_radio)
        && data.updatedAt is timestamp;
    }

    function isValidUserDirectoryEntry(data, expectedUid) {
      return data.keys().hasAll(['uid', 'username', 'displayName', 'allowGroupInvites', 'updatedAt'])
        && data.keys().hasOnly(['uid', 'username', 'usernameLower', 'displayName', 'avatarUrl', 'allowGroupInvites', 'updatedAt'])
        && data.uid is string && data.uid == expectedUid && isValidId(data.uid)
        && isValidDisplayUsername(data.username)
        && (!('usernameLower' in data) || (isValidUsername(data.usernameLower) && data.usernameLower == data.username.lower()))
        && data.displayName is string && data.displayName.size() >= 1 && data.displayName.size() <= 60
        && (!('avatarUrl' in data) || (data.avatarUrl is string && data.avatarUrl.size() <= 35000))
        && data.allowGroupInvites is bool
        && data.updatedAt is timestamp;
    }

    function isValidGroupPermissions(p) {
      return p is map
        && p.keys().hasAll(['canInvite', 'canManageRooms', 'canRemoveMembers'])
        && p.keys().hasOnly(['canInvite', 'canManageRooms', 'canRemoveMembers'])
        && p.canInvite is bool
        && p.canManageRooms is bool
        && p.canRemoveMembers is bool;
    }

    function isValidGroupInvite(data, expectedId) {
      return data.keys().hasAll(['id', 'groupId', 'groupName', 'fromUid', 'fromUsername', 'fromDisplayName', 'toUid', 'toUsername', 'role', 'permissions', 'status', 'createdAt', 'updatedAt'])
        && data.keys().hasOnly(['id', 'groupId', 'groupName', 'fromUid', 'fromUsername', 'fromDisplayName', 'toUid', 'toUsername', 'role', 'permissions', 'status', 'createdAt', 'updatedAt'])
        && data.id is string && data.id == expectedId
        && isValidId(data.groupId)
        && data.id == data.groupId + '_' + data.toUid
        && data.groupName is string && data.groupName.size() >= 1 && data.groupName.size() <= 60
        && data.fromUid is string && isValidId(data.fromUid)
        && isValidUsername(data.fromUsername)
        && data.fromDisplayName is string && data.fromDisplayName.size() >= 1 && data.fromDisplayName.size() <= 60
        && data.toUid is string && isValidId(data.toUid)
        && isValidUsername(data.toUsername)
        && data.role is string && data.role in ['admin', 'member']
        && isValidGroupPermissions(data.permissions)
        && data.status is string && data.status in ['pending', 'accepted', 'declined']
        && data.createdAt is timestamp
        && data.updatedAt is timestamp;
    }

    function isValidChatGroup(data, expectedId) {
      return data.keys().hasAll(['id', 'name', 'description', 'ownerId', 'memberIds', 'memberUsernames', 'createdAt', 'updatedAt'])
        && data.keys().hasOnly(['id', 'name', 'description', 'ownerId', 'memberIds', 'memberUsernames', 'memberRoles', 'memberPermissions', 'lastMessageText', 'lastMessageAt', 'createdAt', 'updatedAt'])
        && data.id is string && data.id == expectedId && isValidId(data.id)
        && data.name is string && data.name.size() >= 1 && data.name.size() <= 60
        && data.description is string && data.description.size() <= 200
        && data.ownerId is string && isValidId(data.ownerId)
        && data.memberIds is list && data.memberIds.size() >= 1 && data.memberIds.size() <= 50
        && data.memberIds[0] is string && isValidId(data.memberIds[0])
        && data.memberUsernames is map && data.memberUsernames.size() <= 50
        && (!('memberRoles' in data) || (data.memberRoles is map && data.memberRoles.size() <= 50))
        && (!('memberPermissions' in data) || (data.memberPermissions is map && data.memberPermissions.size() <= 50))
        && (!('lastMessageText' in data) || (data.lastMessageText is string && data.lastMessageText.size() <= 160))
        && (!('lastMessageAt' in data) || data.lastMessageAt is timestamp)
        && data.createdAt is timestamp
        && data.updatedAt is timestamp;
    }

    function isValidSharedTrack(t) {
      return t is map
        && t.keys().hasAll(['id', 'title', 'artist', 'providerId', 'providerTrackId', 'availability', 'durationSec'])
        && t.keys().hasOnly(['id', 'title', 'artist', 'providerId', 'providerTrackId', 'availability', 'artworkUrl', 'durationSec', 'streamUrl', 'isLive', 'addedBy', 'addedByUsername'])
        && t.id is string && t.id.size() >= 1 && t.id.size() <= 160
        && t.title is string && t.title.size() >= 1 && t.title.size() <= 160
        && t.artist is string && t.artist.size() >= 1 && t.artist.size() <= 120
        && t.providerId is string && t.providerId.size() >= 1 && t.providerId.size() <= 64
        && t.providerTrackId is string && t.providerTrackId.size() >= 1 && t.providerTrackId.size() <= 160
        && t.availability is string && t.availability in ['full', 'preview', 'embed_only', 'region_restricted', 'unavailable', 'local_synth_demo']
        && t.durationSec is number && t.durationSec >= 0 && t.durationSec <= 86400
        && (!('artworkUrl' in t) || (t.artworkUrl is string && t.artworkUrl.size() <= 600))
        && (!('streamUrl' in t) || (t.streamUrl is string && t.streamUrl.size() <= 1000))
        && (!('isLive' in t) || t.isLive is bool)
        && (!('addedBy' in t) || t.addedBy == request.auth.uid || (t.addedBy is string && isValidId(t.addedBy)))
        && (!('addedByUsername' in t) || isValidUsername(t.addedByUsername));
    }

    function isValidTrackQueue(q) {
      return q is list && q.size() <= 25 && (q.size() == 0 || isValidSharedTrack(q[0]));
    }

    function isValidActiveListenersMap(m, maxLen) {
      return m is map && m.size() <= maxLen;
    }

    function isValidGroupMessage(data, expectedGroupId, expectedMessageId) {
      return data.keys().hasAll(['id', 'groupId', 'senderId', 'senderName', 'senderUsername', 'text', 'createdAt'])
        && data.keys().hasOnly(['id', 'groupId', 'senderId', 'senderName', 'senderUsername', 'text', 'sharedTrack', 'createdAt'])
        && data.id is string && data.id == expectedMessageId && isValidId(data.id)
        && data.groupId is string && data.groupId == expectedGroupId && isValidId(data.groupId)
        && data.senderId is string && data.senderId == request.auth.uid && isValidId(data.senderId)
        && data.senderName is string && data.senderName.size() >= 1 && data.senderName.size() <= 60
        && isValidUsername(data.senderUsername)
        && data.text is string && data.text.size() <= 1000
        && (data.text.size() >= 1 || 'sharedTrack' in data)
        && (!('sharedTrack' in data) || isValidSharedTrack(data.sharedTrack))
        && data.createdAt is timestamp;
    }

    function isValidGroupRoom(data, expectedGroupId, expectedRoomId) {
      return data.keys().hasAll(['id', 'groupId', 'slot', 'name', 'isPlaying', 'positionSec', 'queue', 'hostId', 'hostUsername', 'updatedBy', 'updatedByUsername', 'updatedAt'])
        && data.keys().hasOnly(['id', 'groupId', 'slot', 'name', 'currentTrack', 'isPlaying', 'positionSec', 'startedAt', 'queue', 'activeListeners', 'hostId', 'hostUsername', 'updatedBy', 'updatedByUsername', 'updatedAt'])
        && data.id is string && data.id == expectedRoomId && data.id in ['room_1', 'room_2']
        && data.groupId is string && data.groupId == expectedGroupId && isValidId(data.groupId)
        && data.slot is number && ((data.id == 'room_1' && data.slot == 1) || (data.id == 'room_2' && data.slot == 2))
        && data.name is string && data.name.size() >= 1 && data.name.size() <= 60
        && (!('currentTrack' in data) || data.currentTrack == null || data.currentTrack is map)
        && data.isPlaying is bool
        && data.positionSec is number && data.positionSec >= 0 && data.positionSec <= 86400
        && (!('startedAt' in data) || data.startedAt == null || data.startedAt is timestamp)
        && data.queue is list && data.queue.size() <= 25
        && (data.queue.size() == 0 || data.queue[0] is map)
        && (!('activeListeners' in data) || data.activeListeners == null || isValidActiveListenersMap(data.activeListeners, 50))
        && data.hostId is string && isValidId(data.hostId)
        && isValidUsername(data.hostUsername)
        && data.updatedBy is string && data.updatedBy == request.auth.uid && isValidId(data.updatedBy)
        && isValidUsername(data.updatedByUsername)
        && data.updatedAt is timestamp;
    }

    function isValidLiveRoom(data, expectedRoomId) {
      return data.keys().hasAll(['id', 'title', 'description', 'visibility', 'hostId', 'hostName', 'hostUsername', 'isPlaying', 'positionSec', 'queue', 'updatedBy', 'updatedByUsername', 'createdAt', 'updatedAt'])
        && data.keys().hasOnly(['id', 'title', 'description', 'visibility', 'hostId', 'hostName', 'hostUsername', 'currentTrack', 'isPlaying', 'positionSec', 'startedAt', 'queue', 'activeListeners', 'updatedBy', 'updatedByUsername', 'createdAt', 'updatedAt'])
        && data.id is string && data.id == expectedRoomId
        && data.title is string && data.title.size() >= 1 && data.title.size() <= 60
        && data.description is string && data.description.size() <= 200
        && data.visibility is string && data.visibility == 'public'
        && data.hostId is string && data.hostId.size() >= 1 && data.hostId.size() <= 128
        && data.hostName is string && data.hostName.size() >= 1 && data.hostName.size() <= 60
        && isValidUsername(data.hostUsername)
        && (!('currentTrack' in data) || data.currentTrack == null || isValidSharedTrack(data.currentTrack))
        && data.isPlaying is bool
        && data.positionSec is number && data.positionSec >= 0 && data.positionSec <= 86400
        && (!('startedAt' in data) || data.startedAt == null || data.startedAt is timestamp)
        && isValidTrackQueue(data.queue)
        && (!('activeListeners' in data) || data.activeListeners == null || isValidActiveListenersMap(data.activeListeners, 100))
        && data.updatedBy == request.auth.uid
        && isValidUsername(data.updatedByUsername)
        && data.createdAt is timestamp
        && data.updatedAt is timestamp;
    }

    function isValidLiveRoomMessage(data, expectedRoomId, expectedMessageId) {
      return data.keys().hasAll(['id', 'roomId', 'senderId', 'senderName', 'senderUsername', 'text', 'createdAt'])
        && data.keys().hasOnly(['id', 'roomId', 'senderId', 'senderName', 'senderUsername', 'text', 'sharedTrack', 'createdAt'])
        && data.id is string && data.id == expectedMessageId && isValidId(data.id)
        && data.roomId is string && data.roomId == expectedRoomId && isValidId(data.roomId)
        && data.senderId is string && data.senderId == request.auth.uid && isValidId(data.senderId)
        && data.senderName is string && data.senderName.size() >= 1 && data.senderName.size() <= 60
        && isValidUsername(data.senderUsername)
        && data.text is string && data.text.size() <= 1000
        && (data.text.size() >= 1 || 'sharedTrack' in data)
        && (!('sharedTrack' in data) || isValidSharedTrack(data.sharedTrack))
        && data.createdAt is timestamp;
    }

    function hasValidTrackMap(docData) {
      return ('currentTrack' in docData)
        && docData.currentTrack is map
        && ('id' in docData.currentTrack)
        && docData.currentTrack.id is string;
    }

    function isRoomTrackUnchanged(inc, ex) {
      return (!hasValidTrackMap(ex) && !hasValidTrackMap(inc))
        || (hasValidTrackMap(ex) && hasValidTrackMap(inc) && inc.currentTrack.id == ex.currentTrack.id);
    }

    function isValidTrackAutoAdvance(inc, ex) {
      return hasValidTrackMap(ex)
        && (
          (ex.queue is list && ex.queue.size() > 0 && ex.queue[0] is map && ('id' in ex.queue[0]) && hasValidTrackMap(inc) && inc.currentTrack.id == ex.queue[0].id && inc.queue is list && inc.queue.size() == ex.queue.size() - 1)
          || ((!(ex.queue is list) || ex.queue.size() == 0) && !hasValidTrackMap(inc) && inc.isPlaying == false)
        );
    }

    function isValidRoomIdleWakeup(inc, ex) {
      return !hasValidTrackMap(ex)
        && ex.queue is list
        && ex.queue.size() > 0
        && ex.queue[0] is map
        && ('id' in ex.queue[0])
        && hasValidTrackMap(inc)
        && inc.currentTrack.id == ex.queue[0].id
        && inc.queue is list
        && inc.queue.size() == ex.queue.size() - 1;
    }

    function isLiveHostAbsentOrStale(ex) {
      return !('hostId' in ex)
        || !(ex.hostId is string)
        || !('activeListeners' in ex)
        || !(ex.activeListeners is map)
        || ex.activeListeners.size() == 0
        || !(ex.hostId in ex.activeListeners)
        || !(ex.activeListeners[ex.hostId] is map)
        || !('lastSeenMs' in ex.activeListeners[ex.hostId])
        || !(ex.activeListeners[ex.hostId].lastSeenMs is int)
        || (request.time.toMillis() - ex.activeListeners[ex.hostId].lastSeenMs > 20000)
        || (ex.activeListeners[ex.hostId].lastSeenMs - request.time.toMillis() > 60000)
        || !('updatedAt' in ex)
        || !(ex.updatedAt is timestamp)
        || (request.time > ex.updatedAt + duration.value(25, 's'));
    }

    function isGroupMember(groupId) {
      return isSignedIn()
        && exists(/databases/$(database)/documents/chatGroups/$(groupId))
        && (
          ('ownerId' in get(/databases/$(database)/documents/chatGroups/$(groupId)).data
            && get(/databases/$(database)/documents/chatGroups/$(groupId)).data.ownerId == request.auth.uid)
          || ('memberIds' in get(/databases/$(database)/documents/chatGroups/$(groupId)).data
            && get(/databases/$(database)/documents/chatGroups/$(groupId)).data.memberIds is list
            && request.auth.uid in get(/databases/$(database)/documents/chatGroups/$(groupId)).data.memberIds)
        );
    }

    function canManageGroupMembers(groupData, uid) {
      let roles = ('memberRoles' in groupData && groupData.memberRoles is map) ? groupData.memberRoles : {};
      let perms = ('memberPermissions' in groupData && groupData.memberPermissions is map) ? groupData.memberPermissions : {};
      let userRole = (uid in roles && roles[uid] is string) ? roles[uid] : 'member';
      let userPerms = (uid in perms && perms[uid] is map) ? perms[uid] : {};
      let canRemove = ('canRemoveMembers' in userPerms && userPerms.canRemoveMembers == true);
      return groupData.ownerId == uid
        || userRole == 'admin'
        || canRemove;
    }

    function canInviteToGroup(groupId, uid) {
      return isSignedIn()
        && exists(/databases/$(database)/documents/chatGroups/$(groupId))
        && (
          ('ownerId' in get(/databases/$(database)/documents/chatGroups/$(groupId)).data
            && get(/databases/$(database)/documents/chatGroups/$(groupId)).data.ownerId == uid)
          || ('memberIds' in get(/databases/$(database)/documents/chatGroups/$(groupId)).data
            && get(/databases/$(database)/documents/chatGroups/$(groupId)).data.memberIds is list
            && uid in get(/databases/$(database)/documents/chatGroups/$(groupId)).data.memberIds)
        );
    }

    function isLiveRoomPublic(roomId) {
      return get(/databases/$(database)/documents/liveRooms/$(roomId)).data.visibility == 'public';
    }

    // --- /users/{userId} (strictly owner-isolated + admin read-only metrics) ---
    match /users/{userId} {
      allow get: if isValidId(userId) && (isOwner(userId) || isAnalyticsAdmin());
      allow list: if isAnalyticsAdmin();
      allow create: if isOwner(userId)
        && isValidId(userId)
        && isValidUserProfile(incoming(), userId)
        && incoming().createdAt == request.time
        && incoming().updatedAt == request.time;
      allow update: if isOwner(userId)
        && isValidId(userId)
        && isValidUserProfile(incoming(), userId)
        && incoming().uid == existing().uid
        && incoming().createdAt == existing().createdAt
        && incoming().updatedAt == request.time
        && incoming().diff(existing()).affectedKeys().hasOnly([
          'displayName', 'username', 'usernameLower', 'bio', 'avatarUrl', 'favoriteArtists', 'musicInterests', 'updatedAt'
        ]);
      allow delete: if isValidId(userId) && isOwner(userId);

      // --- /users/{userId}/playlists/{playlistId} ---
      match /playlists/{playlistId} {
        allow get: if isValidId(userId) && isValidId(playlistId) && isOwner(userId);
        allow list: if isOwner(userId) && existing().ownerId == request.auth.uid;
        allow create: if isOwner(userId)
          && isValidId(userId)
          && isValidId(playlistId)
          && isValidPlaylist(incoming(), userId, playlistId)
          && incoming().createdAt == request.time
          && incoming().updatedAt == request.time;
        allow update: if isOwner(userId)
          && isValidId(userId)
          && isValidId(playlistId)
          && isValidPlaylist(incoming(), userId, playlistId)
          && incoming().id == existing().id
          && incoming().ownerId == existing().ownerId
          && incoming().createdAt == existing().createdAt
          && incoming().updatedAt == request.time
          && incoming().diff(existing()).affectedKeys().hasOnly([
            'title', 'description', 'isPublic', 'trackIds', 'updatedAt'
          ]);
        allow delete: if isValidId(userId) && isValidId(playlistId) && isOwner(userId);
      }

      // --- /users/{userId}/likedTracks/{trackId} ---
      match /likedTracks/{trackId} {
        allow get: if isValidId(userId) && isValidId(trackId) && isOwner(userId);
        allow list: if isOwner(userId) && existing().userId == request.auth.uid;
        allow create: if isOwner(userId)
          && isValidId(userId)
          && isValidId(trackId)
          && isValidLikedTrack(incoming(), userId, trackId)
          && incoming().createdAt == request.time;
        allow update: if false;
        allow delete: if isValidId(userId) && isValidId(trackId) && isOwner(userId);
      }

      // --- /users/{userId}/listeningEvents/{eventId} ---
      match /listeningEvents/{eventId} {
        allow get: if isValidId(userId) && isValidId(eventId) && isOwner(userId);
        allow list: if isOwner(userId) && existing().userId == request.auth.uid;
        allow create: if isOwner(userId)
          && isValidId(userId)
          && isValidId(eventId)
          && isValidListeningEvent(incoming(), userId, eventId)
          && incoming().timestamp == request.time;
        allow update: if false;
        allow delete: if isValidId(userId) && isValidId(eventId) && isOwner(userId);
      }
    }

    // --- /usernames/{username} (unique handle lookup, no listing allowed) ---
    match /usernames/{username} {
      allow get: if isVerified() && isValidUsername(username);
      allow list: if false;
      allow create: if isVerified()
        && isValidUsername(username)
        && isValidUsernameReservation(incoming())
        && incoming().createdAt == request.time;
      allow update: if false;
      allow delete: if isVerified() && isValidUsername(username) && existing().uid == request.auth.uid;
    }

    // --- /userDirectory/{userId} (verified non-PII friend directory for invitations) ---
    match /userDirectory/{userId} {
      allow get, list: if isVerified();
      allow create: if isOwner(userId)
        && isValidId(userId)
        && isValidUserDirectoryEntry(incoming(), userId)
        && incoming().updatedAt == request.time;
      allow update: if isOwner(userId)
        && isValidId(userId)
        && isValidUserDirectoryEntry(incoming(), userId)
        && incoming().uid == existing().uid
        && incoming().updatedAt == request.time;
      allow delete: if isValidId(userId) && isOwner(userId);
    }

    // --- /userPreferences/{userId} ---
    match /userPreferences/{userId} {
      allow get: if isValidId(userId) && isOwner(userId);
      allow list: if false;
      allow create: if isOwner(userId)
        && isValidId(userId)
        && isValidUserPreferences(incoming(), userId)
        && incoming().updatedAt == request.time;
      allow update: if isOwner(userId)
        && isValidId(userId)
        && isValidUserPreferences(incoming(), userId)
        && incoming().userId == existing().userId
        && incoming().updatedAt == request.time
        && incoming().diff(existing()).affectedKeys().hasOnly([
          'shareActivity', 'shareRecentlyPlayed', 'showOnlineStatus', 'allowGroupInvites', 'publicProfile', 'eqPreset', 'updatedAt'
        ]);
      allow delete: if isValidId(userId) && isOwner(userId);
    }

    // --- /tasteProfiles/{userId} (strictly owner-isolated, fixed 16-category counters) ---
    match /tasteProfiles/{userId} {
      allow get: if isValidId(userId) && isOwner(userId);
      allow list: if false;
      allow create: if isOwner(userId)
        && isValidId(userId)
        && isValidTasteProfile(incoming(), userId)
        && incoming().updatedAt == request.time;
      allow update: if isOwner(userId)
        && isValidId(userId)
        && isValidTasteProfile(incoming(), userId)
        && incoming().userId == existing().userId
        && incoming().updatedAt == request.time
        && incoming().diff(existing()).affectedKeys().hasOnly(['scores', 'totalSignals', 'updatedAt']);
      allow delete: if isValidId(userId) && isOwner(userId);
    }

    // --- /groupInvites/{inviteId} (deterministic id: groupId_toUid) ---
    match /groupInvites/{inviteId} {
      allow get: if isSignedIn()
        && (
          resource == null
          || resource.data.toUid == request.auth.uid
          || resource.data.fromUid == request.auth.uid
          || isGroupMember(resource.data.groupId)
        );
      allow list: if isSignedIn()
        && (
          resource.data.toUid == request.auth.uid
          || resource.data.fromUid == request.auth.uid
          || isGroupMember(resource.data.groupId)
        );
      allow create, update: if isSignedIn()
        && incoming().fromUid == request.auth.uid
        && incoming().toUid != request.auth.uid
        && isValidId(incoming().groupId)
        && isValidId(incoming().toUid)
        && canInviteToGroup(incoming().groupId, request.auth.uid)
        && incoming().updatedAt == request.time;
      // Recipient accepts or declines pending invite
      allow update: if isSignedIn()
        && resource != null
        && resource.data.toUid == request.auth.uid
        && resource.data.status == 'pending'
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status', 'updatedAt'])
        && request.resource.data.status in ['accepted', 'declined']
        && request.resource.data.updatedAt == request.time;
      allow delete: if isSignedIn()
        && resource != null
        && (
          resource.data.fromUid == request.auth.uid
          || resource.data.toUid == request.auth.uid
        );
    }

    // --- /analytics/{docId} (strictly read-only for 'admin' and 'lkg') ---
    match /analytics/{docId} {
      allow read: if isAnalyticsAdmin();
      allow write: if false;
    }

    // --- /chatGroups/{groupId} (private, member-only access + invite acceptance + admin read-only metrics) ---
    match /chatGroups/{groupId} {
      allow get: if isVerified()
        && isValidId(groupId)
        && (request.auth.uid in existing().memberIds || isAnalyticsAdmin());
      allow list: if isVerified()
        && (request.auth.uid in resource.data.memberIds || isAnalyticsAdmin());
      allow create: if isVerified()
        && isValidId(groupId)
        && isValidChatGroup(incoming(), groupId)
        && incoming().ownerId == request.auth.uid
        && request.auth.uid in incoming().memberIds
        && incoming().createdAt == request.time
        && incoming().updatedAt == request.time;
      allow update: if isVerified()
        && isValidId(groupId)
        && isValidChatGroup(incoming(), groupId)
        && incoming().id == existing().id
        && incoming().ownerId == existing().ownerId
        && incoming().createdAt == existing().createdAt
        && incoming().updatedAt == request.time
        && (
          (
            request.auth.uid in existing().memberIds
            && (
              (
                existing().ownerId == request.auth.uid
                && existing().ownerId in incoming().memberIds
                && incoming().diff(existing()).affectedKeys().hasOnly([
                  'name', 'description', 'memberIds', 'memberUsernames', 'memberRoles', 'memberPermissions', 'lastMessageText', 'lastMessageAt', 'updatedAt'
                ])
              )
              ||
              (
                canManageGroupMembers(existing(), request.auth.uid)
                && existing().ownerId in incoming().memberIds
                && incoming().diff(existing()).affectedKeys().hasOnly([
                  'memberIds', 'memberUsernames', 'memberRoles', 'memberPermissions', 'lastMessageText', 'lastMessageAt', 'updatedAt'
                ])
              )
              ||
              (
                existing().ownerId in incoming().memberIds
                && incoming().diff(existing()).affectedKeys().hasOnly([
                  'memberIds', 'memberUsernames', 'memberRoles', 'memberPermissions', 'lastMessageText', 'lastMessageAt', 'updatedAt'
                ])
                && (
                  incoming().memberIds == existing().memberIds
                  || (
                    existing().memberIds.hasAll(incoming().memberIds)
                    && !(request.auth.uid in incoming().memberIds)
                    && incoming().memberIds.size() == existing().memberIds.size() - 1
                  )
                )
              )
            )
          )
          ||
          (
            !(request.auth.uid in existing().memberIds)
            && exists(/databases/$(database)/documents/groupInvites/$(groupId + '_' + request.auth.uid))
            && get(/databases/$(database)/documents/groupInvites/$(groupId + '_' + request.auth.uid)).data.status == 'pending'
            && get(/databases/$(database)/documents/groupInvites/$(groupId + '_' + request.auth.uid)).data.toUid == request.auth.uid
            && get(/databases/$(database)/documents/groupInvites/$(groupId + '_' + request.auth.uid)).data.groupId == groupId
            && existing().ownerId in incoming().memberIds
            && incoming().memberIds.hasAll(existing().memberIds)
            && request.auth.uid in incoming().memberIds
            && incoming().memberIds.size() == existing().memberIds.size() + 1
            && incoming().diff(existing()).affectedKeys().hasOnly([
              'memberIds', 'memberUsernames', 'memberRoles', 'memberPermissions', 'updatedAt'
            ])
          )
        );
      allow delete: if isVerified()
        && isValidId(groupId)
        && existing().ownerId == request.auth.uid;

      // --- /chatGroups/{groupId}/messages/{messageId} ---
      match /messages/{messageId} {
        allow get: if isVerified()
          && isValidId(groupId)
          && isValidId(messageId)
          && isGroupMember(groupId);
        allow list: if isVerified()
          && isGroupMember(groupId);
        allow create: if isVerified()
          && isValidId(groupId)
          && isValidId(messageId)
          && isGroupMember(groupId)
          && isValidGroupMessage(incoming(), groupId, messageId)
          && incoming().createdAt == request.time;
        allow update: if false;
        allow delete: if isVerified()
          && isValidId(groupId)
          && isValidId(messageId)
          && isGroupMember(groupId)
          && (
            existing().senderId == request.auth.uid
            || get(/databases/$(database)/documents/chatGroups/$(groupId)).data.ownerId == request.auth.uid
          );
      }

      // --- /chatGroups/{groupId}/rooms/{roomId} (2 synchronized music rooms per group) ---
      match /rooms/{roomId} {
        allow get: if isSignedIn()
          && isValidId(groupId)
          && isValidId(roomId)
          && isGroupMember(groupId);
        allow list: if isSignedIn()
          && isValidId(groupId)
          && isGroupMember(groupId);
        allow create: if isSignedIn()
          && isValidId(groupId)
          && isValidId(roomId)
          && isGroupMember(groupId)
          && isValidGroupRoom(incoming(), groupId, roomId)
          && incoming().hostId == request.auth.uid
          && incoming().updatedAt == request.time
          && (!('startedAt' in incoming()) || incoming().startedAt == request.time);
        allow update: if isSignedIn()
          && isValidId(groupId)
          && isValidId(roomId)
          && isGroupMember(groupId)
          && incoming().updatedBy == request.auth.uid
          && incoming().updatedAt == request.time
          && (
            // Branch A: Full normalized document write
            (
              isValidGroupRoom(incoming(), groupId, roomId)
              && incoming().id == roomId
              && incoming().groupId == groupId
              && incoming().slot == (roomId == 'room_2' ? 2 : 1)
            )
            ||
            // Branch B: Partial room update (listeners, playback, queue, or renaming)
            (
              incoming().id == existing().id
              && incoming().groupId == existing().groupId
              && incoming().slot == existing().slot
              && incoming().diff(existing()).affectedKeys().hasOnly([
                'name', 'currentTrack', 'isPlaying', 'positionSec', 'startedAt',
                'queue', 'activeListeners', 'hostId', 'hostUsername',
                'updatedBy', 'updatedByUsername', 'updatedAt'
              ])
              && (!('name' in incoming()) || (incoming().name is string && incoming().name.size() >= 1 && incoming().name.size() <= 60))
              && (!('currentTrack' in incoming()) || incoming().currentTrack == null || incoming().currentTrack is map)
              && (!('isPlaying' in incoming()) || incoming().isPlaying is bool)
              && (!('positionSec' in incoming()) || (incoming().positionSec is number && incoming().positionSec >= 0 && incoming().positionSec <= 86400))
              && (!('startedAt' in incoming()) || incoming().startedAt == null || incoming().startedAt is timestamp)
              && (!('queue' in incoming()) || (incoming().queue is list && incoming().queue.size() <= 25))
              && (!('activeListeners' in incoming()) || incoming().activeListeners == null || isValidActiveListenersMap(incoming().activeListeners, 50))
              && (!('hostId' in incoming()) || (incoming().hostId is string && isValidId(incoming().hostId)))
              && (!('hostUsername' in incoming()) || isValidUsername(incoming().hostUsername))
              && isValidUsername(incoming().updatedByUsername)
            )
          );
        allow delete: if isSignedIn()
          && isValidId(groupId)
          && isValidId(roomId)
          && isGroupMember(groupId)
          && get(/databases/$(database)/documents/chatGroups/$(groupId)).data.ownerId == request.auth.uid;
      }
    }

    // --- /liveRooms/{roomId} (Public worldwide community listening rooms) ---
    match /liveRooms/{roomId} {
      allow get: if isValidId(roomId)
        && existing().visibility == 'public';
      allow list: if resource.data.visibility == 'public';
      allow create: if isVerified()
        && isValidId(roomId)
        && isValidLiveRoom(incoming(), roomId)
        && incoming().hostId == request.auth.uid
        && incoming().createdAt == request.time
        && incoming().updatedAt == request.time
        && (!('startedAt' in incoming()) || incoming().startedAt == request.time);
      // Action 1: Listener joining, leaving, heartbeating, or syncing playback without touching metadata, track, queue, or admin
      allow update: if isVerified()
        && isValidId(roomId)
        && incoming().updatedBy == request.auth.uid
        && isValidUsername(incoming().updatedByUsername)
        && incoming().updatedAt == request.time
        && incoming().diff(existing()).affectedKeys().hasOnly([
          'activeListeners', 'updatedBy', 'updatedByUsername', 'updatedAt',
          'isPlaying', 'positionSec', 'startedAt'
        ])
        && incoming().isPlaying is bool
        && incoming().positionSec is number && incoming().positionSec >= 0 && incoming().positionSec <= 86400
        && (!('startedAt' in incoming()) || incoming().startedAt == null || incoming().startedAt is timestamp)
        && (!('activeListeners' in incoming()) || incoming().activeListeners == null || isValidActiveListenersMap(incoming().activeListeners, 100));

      // Action 2: Current Room Admin (hostId) manages songs, queue, title, description, or transfers admin on leave
      allow update: if isVerified()
        && isValidId(roomId)
        && (('hostId' in existing() ? existing().hostId : '') == request.auth.uid)
        && incoming().updatedBy == request.auth.uid
        && isValidUsername(incoming().updatedByUsername)
        && incoming().updatedAt == request.time
        && incoming().diff(existing()).affectedKeys().hasOnly([
          'title', 'description', 'hostId', 'hostName', 'hostUsername',
          'currentTrack', 'isPlaying', 'positionSec', 'startedAt', 'queue',
          'activeListeners', 'updatedBy', 'updatedByUsername', 'updatedAt'
        ])
        && incoming().title is string && incoming().title.size() >= 1 && incoming().title.size() <= 60
        && incoming().description is string && incoming().description.size() <= 200
        && incoming().hostId is string && incoming().hostId.size() >= 1 && incoming().hostId.size() <= 128
        && incoming().hostName is string && incoming().hostName.size() >= 1 && incoming().hostName.size() <= 60
        && isValidUsername(incoming().hostUsername)
        && incoming().isPlaying is bool
        && incoming().positionSec is number && incoming().positionSec >= 0 && incoming().positionSec <= 86400
        && (!('startedAt' in incoming()) || incoming().startedAt == null || incoming().startedAt is timestamp)
        && (!('activeListeners' in incoming()) || incoming().activeListeners == null || isValidActiveListenersMap(incoming().activeListeners, 100))
        && incoming().queue is list && incoming().queue.size() <= 25
        && (incoming().queue.size() == 0 || incoming().queue[0] is map)
        && (!('currentTrack' in incoming()) || incoming().currentTrack == null || incoming().currentTrack is map)
        && (
          incoming().hostId == existing().hostId
          || (
            (('activeListeners' in incoming() && incoming().activeListeners is map) ? incoming().activeListeners : {}).size() > 0
            && incoming().hostId in (('activeListeners' in incoming() && incoming().activeListeners is map) ? incoming().activeListeners : {})
          )
        );

      // Action 3: Non-admin listener advancing queue continuously or waking an idle room
      allow update: if isVerified()
        && isValidId(roomId)
        && incoming().updatedBy == request.auth.uid
        && isValidUsername(incoming().updatedByUsername)
        && incoming().updatedAt == request.time
        && !incoming().diff(existing()).affectedKeys().hasAny([
          'id', 'visibility', 'createdAt', 'hostId', 'hostName', 'hostUsername', 'title', 'description'
        ])
        && incoming().isPlaying is bool
        && incoming().positionSec is number && incoming().positionSec >= 0 && incoming().positionSec <= 86400
        && (!('startedAt' in incoming()) || incoming().startedAt == null || incoming().startedAt is timestamp)
        && (!('activeListeners' in incoming()) || incoming().activeListeners == null || isValidActiveListenersMap(incoming().activeListeners, 100))
        && incoming().queue is list && incoming().queue.size() <= 25
        && (!('currentTrack' in incoming()) || incoming().currentTrack == null || incoming().currentTrack is map)
        && (
          isValidTrackAutoAdvance(incoming(), existing())
          || isValidRoomIdleWakeup(incoming(), existing())
        );

      // Action 4: Verified user joining an empty or stale-host live room claims admin cleanly
      allow update: if isVerified()
        && isValidId(roomId)
        && incoming().updatedBy == request.auth.uid
        && isValidUsername(incoming().updatedByUsername)
        && incoming().updatedAt == request.time
        && isLiveHostAbsentOrStale(existing())
        && incoming().hostId == request.auth.uid
        && incoming().hostName is string && incoming().hostName.size() >= 1 && incoming().hostName.size() <= 60
        && isValidUsername(incoming().hostUsername)
        && incoming().diff(existing()).affectedKeys().hasOnly([
          'hostId', 'hostName', 'hostUsername', 'activeListeners',
          'updatedBy', 'updatedByUsername', 'updatedAt',
          'isPlaying', 'positionSec', 'startedAt', 'currentTrack', 'queue'
        ])
        && incoming().isPlaying is bool
        && incoming().positionSec is number && incoming().positionSec >= 0 && incoming().positionSec <= 86400
        && (!('startedAt' in incoming()) || incoming().startedAt == null || incoming().startedAt is timestamp)
        && (!('activeListeners' in incoming()) || incoming().activeListeners == null || isValidActiveListenersMap(incoming().activeListeners, 100))
        && incoming().queue is list && incoming().queue.size() <= 25
        && (!('currentTrack' in incoming()) || incoming().currentTrack == null || incoming().currentTrack is map);
      allow delete: if isVerified()
        && isValidId(roomId)
        && existing().hostId == request.auth.uid;

      // --- /liveRooms/{roomId}/messages/{messageId} ---
      match /messages/{messageId} {
        allow get: if isValidId(roomId)
          && isValidId(messageId)
          && isLiveRoomPublic(roomId);
        allow list: if isLiveRoomPublic(roomId);
        allow create: if isVerified()
          && isValidId(roomId)
          && isValidId(messageId)
          && isLiveRoomPublic(roomId)
          && isValidLiveRoomMessage(incoming(), roomId, messageId)
          && incoming().createdAt == request.time;
        allow update: if false;
        allow delete: if isVerified()
          && isValidId(roomId)
          && isValidId(messageId)
          && (
            existing().senderId == request.auth.uid
            || get(/databases/$(database)/documents/liveRooms/$(roomId)).data.hostId == request.auth.uid
          );
      }
    }
  }
}
```

---

### 2.4 Required Composite Indexes (`firestore.indexes.json`)

This project has **no** `firestore.indexes.json` file checked into the repo because Enterprise/auto-indexed Firestore instances handle these queries automatically. **However**, if you create a **Standard Edition Firestore (Native mode)** database in a new Firebase project, two queries in `src/context/PlayerContext.tsx` combine an equality filter (`where`) with a descending `orderBy` and **will fail** unless you deploy the following `firestore.indexes.json`:

```json
{
  "indexes": [
    {
      "collectionGroup": "playlists",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "ownerId", "order": "ASCENDING" },
        { "fieldPath": "updatedAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "listeningEvents",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "userId", "order": "ASCENDING" },
        { "fieldPath": "timestamp", "order": "DESCENDING" }
      ]
    }
  ],
  "fieldOverrides": []
}
```

All other Firestore queries in the app rely only on automatic single-field indexes:
- `users/{uid}/likedTracks`: `where('userId', '==', uid), limit(100)`
- `chatGroups`: `where('memberIds', 'array-contains', uid), limit(25|50)`
- `chatGroups/{gid}/messages`: `orderBy('createdAt', 'desc'), limit(50)`
- `chatGroups/{gid}/rooms`: `limit(2)`
- `groupInvites`: `where('toUid', '==', uid), limit(25)` and `where('groupId', '==', activeGroupId), limit(50)`
- `userDirectory`: `limit(100)`
- `liveRooms`: `where('visibility', '==', 'public'), limit(30)`
- `liveRooms/{rid}/messages`: `orderBy('createdAt', 'desc'), limit(60)`

---

### 2.5 Firebase Config Keys & Environment Variable Names

The app resolves Firebase configuration in priority order:
1. Build-time/server file `firebase-applet-config.json` (gitignored, injected into Vite client via `__LOCAL_FIREBASE_CONFIG__`)
2. Client environment variables (`VITE_FIREBASE_*`)
3. Server environment variables (`FIREBASE_*`, falling back to `VITE_FIREBASE_*`)

#### `firebase-applet-config.json` Schema (Redacted Template)

```json
{
  "projectId": "<YOUR_FIREBASE_PROJECT_ID>",
  "appId": "<YOUR_FIREBASE_WEB_APP_ID>",
  "apiKey": "<YOUR_FIREBASE_WEB_API_KEY>",
  "authDomain": "<YOUR_FIREBASE_PROJECT_ID>.firebaseapp.com",
  "firestoreDatabaseId": "<YOUR_FIRESTORE_DATABASE_ID_OR_(default)>",
  "storageBucket": "<YOUR_FIREBASE_PROJECT_ID>.firebasestorage.app",
  "messagingSenderId": "<YOUR_FIREBASE_MESSAGING_SENDER_ID>",
  "measurementId": "",
  "oAuthClientId": "<YOUR_GOOGLE_OAUTH_CLIENT_ID>",
  "recaptchaSiteKey": ""
}
```

#### Client & Server Env Var Names

| Variable Name | Scope | Used By | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_FIREBASE_API_KEY` | Client + Server fallback | `src/lib/firebase.ts`, `server/lib/firebaseVerify.ts`, `server/routes/health.ts` | Firebase Web SDK API key |
| `VITE_FIREBASE_AUTH_DOMAIN` | Client | `src/lib/firebase.ts` | Google Auth popup domain (`<projectId>.firebaseapp.com`) |
| `VITE_FIREBASE_PROJECT_ID` | Client + Server fallback | `src/lib/firebase.ts`, `server/lib/firebaseVerify.ts`, `server/routes/health.ts` | Firebase Project ID & JWT `aud`/`iss` verification |
| `VITE_FIREBASE_STORAGE_BUCKET` | Client | `src/lib/firebase.ts` | Firebase config completeness |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Client | `src/lib/firebase.ts` | Firebase config completeness |
| `VITE_FIREBASE_APP_ID` | Client | `src/lib/firebase.ts` | Firebase Web App ID |
| `VITE_FIREBASE_DATABASE_ID` | Client + Server fallback | `src/lib/firebase.ts`, `server/lib/firebaseVerify.ts` | Named Firestore database ID (defaults to `'(default)'` on client if blank) |
| `VITE_FIREBASE_MEASUREMENT_ID` | Client (optional) | `src/lib/firebase.ts` | Optional GA measurement ID |
| `FIREBASE_PROJECT_ID` | Server override (optional) | `server/lib/firebaseVerify.ts` | Overrides `VITE_FIREBASE_PROJECT_ID` on server |
| `FIREBASE_DATABASE_ID` | Server override (optional) | `server/lib/firebaseVerify.ts` | Overrides `VITE_FIREBASE_DATABASE_ID` on server |
| `FIREBASE_API_KEY` | Server override (optional) | `server/lib/firebaseVerify.ts` | Optional server reference |

> **Important**: `server/lib/firebaseVerify.ts` verifies Firebase ID tokens cryptographically using Google's public RS256 x509 certificates (`https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com`) and calls the Firestore REST API using the caller's own `Bearer <idToken>`. **No Firebase Admin service-account JSON or private key is required.**

---

## 3. Supabase Setup

### 3.1 Trust Model & Access Architecture

- **Server-Side Only**: The browser bundle has **zero** Supabase SDK (`@supabase/supabase-js` is not installed) and **zero** direct browser-to-Supabase calls. All communication happens via Express routes (`/api/catalogue/*`, `/api/playlists/*`, `/api/analytics/*`) using Node `fetch()` against Supabase PostgREST (`/rest/v1/...`).
- **Authentication & RLS Bridge**:
  - `anon` and `authenticated` Postgres roles are granted `SELECT`-only access on `public.songs` (`status = 'active'`), `public.playlists`, and `public.playlist_items`.
  - All `INSERT` / `UPDATE` / `DELETE` operations, `public.user_playlists`, `public.youtube_quota_logs`, `public.catalog_maintenance_logs`, and all 3 RPCs are **locked down** from `anon`/`authenticated` and execute exclusively from the Express backend using `SUPABASE_SECRET_KEY` (service_role or opaque `sb_secret_...` key).
  - For user-scoped `user_playlists` operations and admin catalog actions (`POST /api/playlists/dedupe`), Express verifies the caller's Firebase ID token (`verifyFirebaseIdToken` / `verifyAnalyticsAdminToken` in `server/lib/firebaseVerify.ts`), extracts the verified Firebase `uid`, and scopes `user_playlists.user_id = uid` on the server.
- **No Storage Buckets / Realtime / Edge Functions**: Supabase Storage, Realtime channels, Supabase Auth, and Edge Functions are **not used**.

---

### 3.2 Complete SQL Schema, RLS Policies & RPC Functions (Verbatim)

Run the two idempotent migrations in `/supabase/migrations/` in exact numeric order in the Supabase **SQL Editor**.

#### Migration 1: `supabase/migrations/001_relational_playlists.sql`

```sql
-- ============================================================================
-- Migration: 001_relational_playlists.sql
-- Purpose: Complete relational playlist system on top of canonical `songs(video_id)`
-- Notes:
--   - Auth, user favorites, history, chats, and live rooms remain on Firebase.
--   - Public browser clients (`anon`, `authenticated`) are strictly SELECT-only.
--   - All writes, YouTube imports, and quota updates run server-side using
--     SUPABASE_SECRET_KEY (never exposed to browser bundles).
--   - Safe to re-run (idempotent).
-- ============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- 1. Canonical `songs` catalog (keyed by YouTube 11-char video_id)
create table if not exists public.songs (
  video_id text primary key,
  title text not null,
  artist_name text not null,
  mood text,
  search_tags text,
  tags text[] not null default '{}'::text[],
  is_remix boolean not null default false,
  version text not null default 'normal',
  duration_sec integer,
  description text,
  status text not null default 'active' check (length(btrim(status)) > 0),
  fetched_at timestamptz not null default now()
);

alter table public.songs add column if not exists search_tags text;
alter table public.songs add column if not exists tags text[] not null default '{}'::text[];
alter table public.songs add column if not exists is_remix boolean not null default false;
alter table public.songs add column if not exists version text not null default 'normal';
alter table public.songs add column if not exists duration_sec integer;
alter table public.songs add column if not exists description text;

-- Deduplicate any pre-existing duplicate video_id rows (keep newest record)
delete from public.songs a
using public.songs b
where a.video_id = b.video_id
  and (
    a.fetched_at < b.fetched_at
    or (a.fetched_at = b.fetched_at and a.ctid < b.ctid)
  );

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_attribute att on att.attrelid = c.conrelid and att.attnum = any(c.conkey)
    where c.conrelid = 'public.songs'::regclass
      and c.contype in ('p', 'u')
      and att.attname = 'video_id'
      and array_length(c.conkey, 1) = 1
  ) then
    alter table public.songs add constraint songs_video_id_unique unique (video_id);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.songs'::regclass
      and conname = 'songs_version_check'
  ) then
    alter table public.songs
      add constraint songs_version_check
      check (version in ('normal', 'slowed', 'super_slowed', 'fast', 'remix', 'lofi', 'live', 'acoustic', 'instrumental', 'other'));
  end if;
end $$;

-- 2. Relational `playlists` (preserve legacy text-PK table as backup if present)
do $$
declare
  v_id_type text;
begin
  select data_type into v_id_type
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'playlists'
    and column_name = 'id';

  if v_id_type is not null and v_id_type <> 'uuid' then
    -- Drop old FK from songs.playlist_id before renaming legacy table
    if exists (
      select 1
      from information_schema.table_constraints tc
      where tc.table_schema = 'public'
        and tc.table_name = 'songs'
        and tc.constraint_type = 'FOREIGN KEY'
        and tc.constraint_name = 'songs_playlist_id_fkey'
    ) then
      alter table public.songs drop constraint songs_playlist_id_fkey;
    end if;

    if not exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'playlists_legacy_backup'
    ) then
      alter table public.playlists rename to playlists_legacy_backup;
    end if;
  end if;
end $$;

create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  source_title text,
  youtube_playlist_id text,
  source_type text not null default 'manual' check (source_type in ('youtube', 'manual', 'ai')),
  sync_mode text not null default 'append_only' check (sync_mode in ('mirror', 'append_only')),
  tags text[] not null default '{}'::text[],
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);

-- Unique constraint allows unlimited NULLs (manual/AI playlists) and matches PostgREST on_conflict
drop index if exists public.idx_playlists_youtube_id_unique;
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_attribute att on att.attrelid = c.conrelid and att.attnum = any(c.conkey)
    where c.conrelid = 'public.playlists'::regclass
      and c.contype in ('p', 'u')
      and att.attname = 'youtube_playlist_id'
      and array_length(c.conkey, 1) = 1
  ) then
    alter table public.playlists
      add constraint playlists_youtube_playlist_id_unique unique (youtube_playlist_id);
  end if;
end $$;

create index if not exists idx_playlists_name_lower on public.playlists (lower(name));
create index if not exists idx_playlists_tags_gin on public.playlists using gin (tags);
create index if not exists idx_playlists_source_type on public.playlists (source_type);

-- 3. Junction table `playlist_items` (many-to-many without duplicating songs)
create table if not exists public.playlist_items (
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  song_video_id text not null references public.songs(video_id) on delete cascade,
  position integer not null check (position >= 1),
  added_at timestamptz not null default now(),
  primary key (playlist_id, song_video_id)
);

create index if not exists idx_playlist_items_order on public.playlist_items (playlist_id, position);
create index if not exists idx_playlist_items_song on public.playlist_items (song_video_id);

-- 4. Song search & tag indexes
create index if not exists idx_songs_title_lower on public.songs (lower(title));
create index if not exists idx_songs_artist_lower on public.songs (lower(artist_name));
create index if not exists idx_songs_mood_lower on public.songs (lower(mood));
create index if not exists idx_songs_status on public.songs (status);
create index if not exists idx_songs_is_remix on public.songs (is_remix);
create index if not exists idx_songs_version on public.songs (version);
create index if not exists idx_songs_tags_gin on public.songs using gin (tags);
create index if not exists idx_songs_title_trgm on public.songs using gin (lower(title) gin_trgm_ops);
create index if not exists idx_songs_artist_trgm on public.songs using gin (lower(artist_name) gin_trgm_ops);
create index if not exists idx_songs_search_tags_trgm on public.songs using gin (lower(search_tags) gin_trgm_ops);

-- 5. Daily YouTube quota tracking (server-only)
create table if not exists public.youtube_quota_logs (
  day_utc date not null default (timezone('utc', now())::date),
  bucket text not null check (bucket in ('search.list', 'playlistItems.list', 'videos.list', 'playlists.list', 'total')),
  units integer not null default 0 check (units >= 0),
  updated_at timestamptz not null default now(),
  primary key (day_utc, bucket)
);

create or replace function public.increment_youtube_quota(p_bucket text, p_units integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := timezone('utc', now())::date;
  v_safe_units integer := greatest(0, coalesce(p_units, 0));
begin
  if p_bucket not in ('search.list', 'playlistItems.list', 'videos.list', 'playlists.list') then
    raise exception 'Invalid YouTube quota bucket: %', p_bucket;
  end if;

  insert into public.youtube_quota_logs (day_utc, bucket, units, updated_at)
  values (v_today, p_bucket, v_safe_units, now())
  on conflict (day_utc, bucket)
  do update set
    units = public.youtube_quota_logs.units + excluded.units,
    updated_at = now();

  insert into public.youtube_quota_logs (day_utc, bucket, units, updated_at)
  values (v_today, 'total', v_safe_units, now())
  on conflict (day_utc, bucket)
  do update set
    units = public.youtube_quota_logs.units + excluded.units,
    updated_at = now();
end;
$$;

-- Restrict RPC strictly to server/service_role (revoke from public clients)
revoke execute on function public.increment_youtube_quota(text, integer) from public, anon, authenticated;

-- 6. Row Level Security (RLS) & Write Guards
alter table public.songs enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_items enable row level security;
alter table public.youtube_quota_logs enable row level security;

revoke all on table public.songs from anon, authenticated;
revoke all on table public.playlists from anon, authenticated;
revoke all on table public.playlist_items from anon, authenticated;
revoke all on table public.youtube_quota_logs from anon, authenticated;

grant select on table public.songs to anon, authenticated;
grant select on table public.playlists to anon, authenticated;
grant select on table public.playlist_items to anon, authenticated;

drop policy if exists "Public read active songs" on public.songs;
create policy "Public read active songs"
  on public.songs
  for select
  to anon, authenticated
  using (status = 'active');

drop policy if exists "Public read playlists" on public.playlists;
create policy "Public read playlists"
  on public.playlists
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Public read playlist items" on public.playlist_items;
create policy "Public read playlist items"
  on public.playlist_items
  for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.songs s
      where s.video_id = playlist_items.song_video_id
        and s.status = 'active'
    )
  );
```

#### Migration 2: `supabase/migrations/002_canonical_names_dedupe_and_admin_rpc.sql`

```sql
-- ============================================================================
-- Migration: 002_canonical_names_dedupe_and_admin_rpc.sql
-- Purpose:
--   1. Separate canonical global `playlists.name` / `source_title` from per-user
--      custom display aliases (`public.user_playlists.custom_name`).
--   2. Add safe, idempotent song + playlist deduplication & tag union-merge RPC
--      (`public.dedupe_and_merge_catalog()`) plus maintenance run log table.
--   3. Add secure admin-only storage & catalog analytics RPC
--      (`public.get_catalog_storage_and_stats()`).
-- Security:
--   - Public browser clients (`anon`, `authenticated`) remain strictly SELECT-only
--     on `songs`, `playlists`, and `playlist_items`.
--   - `user_playlists`, `catalog_maintenance_logs`, `youtube_quota_logs`, and
--     both RPCs are locked to server/service_role only.
-- Safe to re-run (idempotent).
-- ============================================================================

-- 1. Per-user custom playlist display aliases (never mutates shared `playlists.name`)
create table if not exists public.user_playlists (
  user_id text not null check (length(btrim(user_id)) > 0 and length(user_id) <= 128),
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  custom_name text not null check (length(btrim(custom_name)) > 0 and length(custom_name) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, playlist_id)
);

create index if not exists idx_user_playlists_playlist
  on public.user_playlists (playlist_id);

-- Backfill: if any YouTube playlist previously stored a custom name inside `playlists.name`,
-- preserve that label in `user_playlists` under 'legacy_migrated' and restore canonical `name`.
insert into public.user_playlists (user_id, playlist_id, custom_name)
select 'legacy_migrated', p.id, left(btrim(p.name), 120)
from public.playlists p
where p.source_type = 'youtube'
  and p.source_title is not null
  and length(btrim(p.source_title)) > 0
  and lower(btrim(p.name)) <> lower(btrim(p.source_title))
on conflict (user_id, playlist_id) do nothing;

update public.playlists
set name = left(btrim(source_title), 200)
where source_type = 'youtube'
  and source_title is not null
  and length(btrim(source_title)) > 0
  and lower(btrim(name)) <> lower(btrim(source_title));

-- Keep non-partial unique constraint on youtube_playlist_id (allows unlimited NULLs)
drop index if exists public.idx_playlists_youtube_id_unique;
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_attribute att on att.attrelid = c.conrelid and att.attnum = any(c.conkey)
    where c.conrelid = 'public.playlists'::regclass
      and c.contype in ('p', 'u')
      and att.attname = 'youtube_playlist_id'
      and array_length(c.conkey, 1) = 1
  ) then
    alter table public.playlists
      add constraint playlists_youtube_playlist_id_unique unique (youtube_playlist_id);
  end if;
end $$;

-- Ensure junction PK (playlist_id, song_video_id) exists
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.playlist_items'::regclass
      and c.contype = 'p'
  ) then
    alter table public.playlist_items
      add constraint playlist_items_pkey primary key (playlist_id, song_video_id);
  end if;
end $$;

-- 2. Maintenance / Deduplication Run History (server-only)
create table if not exists public.catalog_maintenance_logs (
  id bigserial primary key,
  ran_at timestamptz not null default now(),
  merged_songs integer not null default 0,
  unioned_tags integer not null default 0,
  removed_playlists integer not null default 0,
  migrated_items integer not null default 0,
  migrated_aliases integer not null default 0,
  notes text
);

create index if not exists idx_catalog_maintenance_ran_at
  on public.catalog_maintenance_logs (ran_at desc);

-- Ensure `songs` and `playlists` have helpful created/fetched indexes for growth charts
create index if not exists idx_songs_fetched_at on public.songs (fetched_at desc);
create index if not exists idx_playlists_created_at on public.playlists (created_at desc);
create index if not exists idx_playlist_items_added_at on public.playlist_items (added_at desc);

-- 3. Automatic Deduplication & Tag Union-Merge RPC
create or replace function public.dedupe_and_merge_catalog()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_merged_songs integer := 0;
  v_unioned_tags integer := 0;
  v_removed_playlists integer := 0;
  v_migrated_items integer := 0;
  v_migrated_aliases integer := 0;
  v_row record;
  v_dup record;
  v_merged_tags text[];
  v_old_tag_count integer;
  v_new_tag_count integer;
  v_total_songs integer := 0;
  v_total_playlists integer := 0;
  v_total_items integer := 0;
  v_moved integer := 0;
begin
  -- Step A: Deduplicate songs whose trimmed video_id collides with another canonical row
  for v_row in
    select btrim(video_id) as canon_id, count(*) as cnt
    from public.songs
    where length(btrim(video_id)) > 0
    group by btrim(video_id)
    having count(*) > 1
  loop
    for v_dup in
      select video_id, tags, is_remix, version, duration_sec, description
      from public.songs
      where btrim(video_id) = v_row.canon_id
        and video_id <> v_row.canon_id
    loop
      if exists (select 1 from public.songs where video_id = v_row.canon_id) then
        select coalesce(array_length(tags, 1), 0) into v_old_tag_count
        from public.songs where video_id = v_row.canon_id;

        update public.songs canon
        set
          tags = coalesce((
            select array_agg(distinct lower(btrim(t)) order by lower(btrim(t)))
            from unnest(coalesce(canon.tags, '{}'::text[]) || coalesce(v_dup.tags, '{}'::text[])) as t
            where btrim(t) <> ''
          ), '{}'::text[]),
          is_remix = canon.is_remix or coalesce(v_dup.is_remix, false),
          version = case when canon.version = 'normal' and v_dup.version is not null and v_dup.version <> 'normal' then v_dup.version else canon.version end,
          duration_sec = coalesce(nullif(canon.duration_sec, 0), v_dup.duration_sec),
          description = case when length(coalesce(v_dup.description, '')) > length(coalesce(canon.description, '')) then v_dup.description else canon.description end
        where canon.video_id = v_row.canon_id;

        select coalesce(array_length(tags, 1), 0) into v_new_tag_count
        from public.songs where video_id = v_row.canon_id;
        v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

        -- Re-point playlist_items arrows without violating composite PK
        insert into public.playlist_items (playlist_id, song_video_id, position, added_at)
        select pi.playlist_id, v_row.canon_id, pi.position, pi.added_at
        from public.playlist_items pi
        where pi.song_video_id = v_dup.video_id
        on conflict (playlist_id, song_video_id) do nothing;
        get diagnostics v_moved = row_count;
        v_migrated_items := v_migrated_items + v_moved;

        delete from public.playlist_items where song_video_id = v_dup.video_id;
        delete from public.songs where video_id = v_dup.video_id;
        v_merged_songs := v_merged_songs + 1;
      end if;
    end loop;
  end loop;

  -- Step B: Normalize & deduplicate tag arrays inside every canonical song row
  for v_row in
    select video_id, tags
    from public.songs
    where tags is not null and array_length(tags, 1) > 0
  loop
    select coalesce(array_agg(distinct lower(btrim(t)) order by lower(btrim(t))), '{}'::text[])
      into v_merged_tags
    from unnest(v_row.tags) as t
    where btrim(t) <> '';

    if v_merged_tags is distinct from v_row.tags then
      update public.songs
      set tags = v_merged_tags
      where video_id = v_row.video_id;
      v_unioned_tags := v_unioned_tags + 1;
    end if;
  end loop;

  -- Step C: Deduplicate playlists sharing normalized canonical/source title AND identical video_id set
  for v_row in
    with pl_sig as (
      select
        p.id,
        coalesce(nullif(lower(btrim(p.source_title)), ''), lower(btrim(p.name))) as norm_title,
        coalesce((
          select string_agg(pi.song_video_id, ',' order by pi.song_video_id)
          from public.playlist_items pi
          where pi.playlist_id = p.id
        ), '') as vid_sig,
        case when p.youtube_playlist_id is not null then 0 else 1 end as pref_rank,
        p.created_at
      from public.playlists p
    ),
    grouped as (
      select
        norm_title,
        vid_sig,
        count(*) as dup_count,
        (array_agg(id order by pref_rank asc, created_at asc, id asc))[1] as canon_id,
        array_agg(id order by pref_rank asc, created_at asc, id asc) as all_ids
      from pl_sig
      where norm_title <> ''
        and vid_sig <> ''
      group by norm_title, vid_sig
      having count(*) > 1
    )
    select canon_id, all_ids
    from grouped
  loop
    for v_dup in
      select id, tags, source_title, youtube_playlist_id
      from public.playlists
      where id = any(v_row.all_ids)
        and id <> v_row.canon_id
    loop
      -- Union-merge tags onto canonical playlist
      select coalesce(array_length(tags, 1), 0) into v_old_tag_count
      from public.playlists where id = v_row.canon_id;

      update public.playlists canon
      set
        tags = coalesce((
          select array_agg(distinct lower(btrim(t)) order by lower(btrim(t)))
          from unnest(coalesce(canon.tags, '{}'::text[]) || coalesce(v_dup.tags, '{}'::text[])) as t
          where btrim(t) <> ''
        ), '{}'::text[]),
        source_title = coalesce(nullif(btrim(canon.source_title), ''), v_dup.source_title)
      where canon.id = v_row.canon_id;

      select coalesce(array_length(tags, 1), 0) into v_new_tag_count
      from public.playlists where id = v_row.canon_id;
      v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

      -- Migrate any unique playlist_items arrows
      insert into public.playlist_items (playlist_id, song_video_id, position, added_at)
      select v_row.canon_id, pi.song_video_id, pi.position, pi.added_at
      from public.playlist_items pi
      where pi.playlist_id = v_dup.id
      on conflict (playlist_id, song_video_id) do nothing;
      get diagnostics v_moved = row_count;
      v_migrated_items := v_migrated_items + v_moved;

      -- Migrate any per-user custom aliases
      insert into public.user_playlists (user_id, playlist_id, custom_name, created_at, updated_at)
      select up.user_id, v_row.canon_id, up.custom_name, up.created_at, now()
      from public.user_playlists up
      where up.playlist_id = v_dup.id
      on conflict (user_id, playlist_id) do nothing;
      get diagnostics v_moved = row_count;
      v_migrated_aliases := v_migrated_aliases + v_moved;

      -- Delete duplicate playlist (cascades redundant junction & alias rows)
      delete from public.playlists where id = v_dup.id;
      v_removed_playlists := v_removed_playlists + 1;
    end loop;
  end loop;

  select count(*) into v_total_songs from public.songs;
  select count(*) into v_total_playlists from public.playlists;
  select count(*) into v_total_items from public.playlist_items;

  insert into public.catalog_maintenance_logs (
    merged_songs, unioned_tags, removed_playlists, migrated_items, migrated_aliases, notes
  ) values (
    v_merged_songs, v_unioned_tags, v_removed_playlists, v_migrated_items, v_migrated_aliases,
    case when v_merged_songs = 0 and v_removed_playlists = 0
      then 'Catalog already clean'
      else 'Merged duplicate entries and unioned tags'
    end
  );

  return jsonb_build_object(
    'merged_songs', v_merged_songs,
    'unioned_tags', v_unioned_tags,
    'removed_playlists', v_removed_playlists,
    'migrated_items', v_migrated_items,
    'migrated_aliases', v_migrated_aliases,
    'total_songs', v_total_songs,
    'total_playlists', v_total_playlists,
    'total_playlist_items', v_total_items,
    'ran_at', now()
  );
end;
$$;

-- 4. Admin-only Storage Size & Catalog Analytics RPC
create or replace function public.get_catalog_storage_and_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_db_bytes bigint := 0;
  v_songs_bytes bigint := 0;
  v_playlists_bytes bigint := 0;
  v_items_bytes bigint := 0;
  v_user_pl_bytes bigint := 0;
  v_quota_bytes bigint := 0;
  v_songs_count integer := 0;
  v_playlists_count integer := 0;
  v_items_count integer := 0;
  v_aliases_count integer := 0;
  v_by_source jsonb := '{}'::jsonb;
  v_top_tags jsonb := '[]'::jsonb;
  v_growth jsonb := '[]'::jsonb;
  v_quota_daily jsonb := '[]'::jsonb;
  v_maintenance jsonb := '{}'::jsonb;
begin
  select pg_database_size(current_database()) into v_db_bytes;
  select coalesce(pg_total_relation_size('public.songs'), 0) into v_songs_bytes;
  select coalesce(pg_total_relation_size('public.playlists'), 0) into v_playlists_bytes;
  select coalesce(pg_total_relation_size('public.playlist_items'), 0) into v_items_bytes;
  select coalesce(pg_total_relation_size('public.user_playlists'), 0) into v_user_pl_bytes;
  select coalesce(pg_total_relation_size('public.youtube_quota_logs'), 0) into v_quota_bytes;

  select count(*) into v_songs_count from public.songs;
  select count(*) into v_playlists_count from public.playlists;
  select count(*) into v_items_count from public.playlist_items;
  select count(*) into v_aliases_count from public.user_playlists;

  select coalesce(jsonb_object_agg(source_type, cnt), '{}'::jsonb)
    into v_by_source
  from (
    select source_type, count(*)::integer as cnt
    from public.playlists
    group by source_type
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object('tag', tag, 'count', cnt) order by cnt desc), '[]'::jsonb)
    into v_top_tags
  from (
    select lower(btrim(t)) as tag, count(*)::integer as cnt
    from public.songs, unnest(coalesce(tags, '{}'::text[])) as t
    where btrim(t) <> ''
    group by lower(btrim(t))
    order by cnt desc
    limit 12
  ) tg;

  select coalesce(jsonb_agg(jsonb_build_object(
    'date', d.day::text,
    'songs', coalesce(sc.cnt, 0),
    'playlists', coalesce(pc.cnt, 0),
    'items', coalesce(ic.cnt, 0)
  ) order by d.day asc), '[]'::jsonb)
    into v_growth
  from (
    select generate_series(
      (timezone('utc', now())::date - interval '13 days')::date,
      timezone('utc', now())::date,
      interval '1 day'
    )::date as day
  ) d
  left join (
    select timezone('utc', fetched_at)::date as day, count(*)::integer as cnt
    from public.songs
    group by 1
  ) sc on sc.day = d.day
  left join (
    select timezone('utc', created_at)::date as day, count(*)::integer as cnt
    from public.playlists
    group by 1
  ) pc on pc.day = d.day
  left join (
    select timezone('utc', added_at)::date as day, count(*)::integer as cnt
    from public.playlist_items
    group by 1
  ) ic on ic.day = d.day;

  select coalesce(jsonb_agg(jsonb_build_object(
    'day_utc', day_utc::text,
    'bucket', bucket,
    'units', units
  ) order by day_utc asc), '[]'::jsonb)
    into v_quota_daily
  from public.youtube_quota_logs
  where day_utc >= (timezone('utc', now())::date - interval '13 days')::date;

  select jsonb_build_object(
    'runs', count(*)::integer,
    'total_merged_songs', coalesce(sum(merged_songs), 0)::integer,
    'total_unioned_tags', coalesce(sum(unioned_tags), 0)::integer,
    'total_removed_playlists', coalesce(sum(removed_playlists), 0)::integer,
    'last_run', (
      select jsonb_build_object(
        'ran_at', l.ran_at,
        'merged_songs', l.merged_songs,
        'unioned_tags', l.unioned_tags,
        'removed_playlists', l.removed_playlists,
        'migrated_items', l.migrated_items,
        'migrated_aliases', l.migrated_aliases
      )
      from public.catalog_maintenance_logs l
      order by l.ran_at desc
      limit 1
    )
  ) into v_maintenance
  from public.catalog_maintenance_logs;

  return jsonb_build_object(
    'db_size_bytes', v_db_bytes,
    'db_limit_bytes', 524288000,
    'table_sizes', jsonb_build_object(
      'songs', v_songs_bytes,
      'playlists', v_playlists_bytes,
      'playlist_items', v_items_bytes,
      'user_playlists', v_user_pl_bytes,
      'youtube_quota_logs', v_quota_bytes
    ),
    'counts', jsonb_build_object(
      'songs', v_songs_count,
      'playlists', v_playlists_count,
      'playlist_items', v_items_count,
      'user_playlists', v_aliases_count
    ),
    'by_source', v_by_source,
    'top_tags', v_top_tags,
    'growth_daily', v_growth,
    'quota_daily', v_quota_daily,
    'maintenance', v_maintenance,
    'measured_at', now()
  );
end;
$$;

-- 5. Lock down RLS & RPC execution strictly to server/service_role
alter table public.user_playlists enable row level security;
alter table public.catalog_maintenance_logs enable row level security;

revoke all on table public.user_playlists from anon, authenticated;
revoke all on table public.catalog_maintenance_logs from anon, authenticated;

revoke execute on function public.dedupe_and_merge_catalog() from public, anon, authenticated;
revoke execute on function public.get_catalog_storage_and_stats() from public, anon, authenticated;
```

---

### 3.3 Supabase & Server Env Var Names (Never Prefix with `VITE_`)

| Variable Name | Default / Notes | Used By | Purpose |
| :--- | :--- | :--- | :--- |
| `SUPABASE_URL` | Required (`https://...` or localhost) | `searchMusic.ts`, `relationalPlaylists.ts`, `youtubeQuota.ts` | Base origin for PostgREST (`/rest/v1/...`) |
| `SUPABASE_PUBLISHABLE_KEY` | Optional read fallback | `searchMusic.ts`, `relationalPlaylists.ts` | Used for `SELECT` only if `SUPABASE_SECRET_KEY` is absent |
| `SUPABASE_SECRET_KEY` | Required for all writes & RPCs | `searchMusic.ts`, `relationalPlaylists.ts`, `youtubeQuota.ts` | Upserts, playlist writes, `user_playlists`, RPCs |
| `SUPABASE_CACHE_TEST_MODE` | `"false"` | `server/providers/searchMusic.ts` | When `"true"`, auto-tags & upserts YouTube API search misses into `public.songs` |
| `SUPABASE_CACHE_MAX_SAVE` | `"5"` (clamped `1..25`) | `server/providers/searchMusic.ts` | Max new tracks saved per YouTube search miss |
| `YOUTUBE_API_KEY` | Required for YT API fallback/sync | `server/providers/youtube.ts`, `relationalPlaylists.ts` | YouTube Data API v3 calls |
| `YOUTUBE_DAILY_QUOTA_CAP` | `"8000"` | `server/providers/youtubeQuota.ts` | Daily server YouTube API unit cap |
| `YOUTUBE_SEARCH_DAILY_CAP` | `"2500"` | `server/providers/youtubeQuota.ts` | Daily cap specifically for expensive `search.list` (100 units) |
| `YOUTUBE_SEARCH_COOLDOWN_MS` | `"15000"` | `server/providers/youtubeQuota.ts` | Per-query cooldown preventing duplicate `search.list` bursts |
| `YOUTUBE_PLAYLIST_SYNC_TTL_MS` | `"21600000"` (6h) | `server/providers/youtubeQuota.ts`, `relationalPlaylists.ts` | Minimum interval before re-syncing a YouTube playlist |
| `GEMINI_API_KEY` / `MUSIC_API_KEY` | Required for AI assistant & AI song tagging | `server/gemini.ts`, `server/providers/songTagging.ts` | Gemini AI chat & `generateSongTagsWithAI()` |
| `JAMENDO_CLIENT_ID` | Optional | `server/providers/jamendo.ts` | Enables Jamendo catalogue provider |

---

## 4. App Wiring & Sync Flow

### 4.1 Initialization Patterns

#### Client Firebase Init (`vite.config.ts` + `src/lib/firebase.ts`)
`vite.config.ts` reads `/firebase-applet-config.json` (if present on disk) and injects it into `define.__LOCAL_FIREBASE_CONFIG__`:

```ts
// vite.config.ts
const localFirebasePath = path.resolve(__dirname, 'firebase-applet-config.json');
const localFirebaseConfig = fs.existsSync(localFirebasePath)
  ? JSON.parse(fs.readFileSync(localFirebasePath, 'utf8'))
  : null;
```

`src/lib/firebase.ts` picks `localConfig` first and falls back to `import.meta.env.VITE_FIREBASE_*` (ignoring placeholder/boolean strings like `'t'`, `'true'`, `'null'`, `'undefined'`), then initializes Firestore on `firestoreDatabaseId || '(default)'`:

```ts
const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
```

#### Server Firebase Token & Admin Verification (`server/lib/firebaseVerify.ts`)
- `verifyFirebaseIdToken(idToken)`:
  1. Validates JWT header (`alg === 'RS256'`, `kid`), `aud === projectId`, `iss === https://securetoken.google.com/${projectId}`, `exp > now`, `iat <= now + 300`.
  2. Fetches & caches Google's x509 certs (`max-age` clamped `300..21600` seconds) and verifies the RSA-SHA256 signature with Node `crypto.createVerify('RSA-SHA256')`.
- `verifyAnalyticsAdminToken(idToken)`:
  1. Requires `emailVerified === true`.
  2. Queries Firestore REST API: `GET https://firestore.googleapis.com/v1/projects/${projectId}/databases/${firestoreDatabaseId}/documents/users/${uid}` using `Authorization: Bearer ${idToken}`.
  3. Checks that `usernameLower` (or `username.toLowerCase()`) is `'admin'` or `'lkg'`.

#### Server Supabase REST Auth Pattern (`searchMusic.ts`, `relationalPlaylists.ts`, `youtubeQuota.ts`)
Supports both legacy Supabase JWT keys (`eyJ...`, sent in both `apikey` and `Authorization: Bearer ...` headers) and newer opaque `sb_secret_...` / `sb_publishable_...` keys (sent via `apikey` header only):

```ts
function buildSupabaseHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    Accept: 'application/json',
    ...extra,
  };
  if (apiKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}
```

---

### 4.2 Exact Read / Write & Real-Time Sync Flows

#### A. Auth, Profile Bootstrapping & Handle Uniqueness (`src/context/AuthContext.tsx`)
1. On app mount: `testFirestoreConnection()` probes `getDocFromServer(doc(db, 'test', 'connection'))`. Receiving `permission-denied` proves server reachability (`true`); `"the client is offline"` returns `false`.
2. `onAuthStateChanged` calls `ensureUserDocs(firebaseUser)`:
   - Reads `/users/{uid}`.
   - **If new user**: Runs a Firestore `runTransaction` to atomically claim `/usernames/{usernameLower}` (appending 4 UID chars if colliding) and create `/users/{uid}` with `serverTimestamp()`. Fires `/api/analytics/event` (`user_seen`, `isNewSignup: true`).
   - **If existing user missing `usernameLower`**: Runs a background transaction to backfill `/usernames/{usernameLower}` and `users/{uid}.usernameLower`.
   - Reads/creates `/userPreferences/{uid}` (`DEFAULT_PRIVACY_SETTINGS` + `eqPreset: 'flat'`).
   - Upserts non-PII `/userDirectory/{uid}` (syncing `username`, `usernameLower`, `displayName`, bounded `avatarUrl`, `allowGroupInvites`).
3. **Profile Save (`saveProfile`)**: Uses `runTransaction` to verify new handle availability in `/usernames/{newLower}`, delete old `/usernames/{oldLower}`, claim new handle, update `/users/{uid}`, update `/userDirectory/{uid}`, and `writeBatch`-sync `memberUsernames.${uid}` across up to 50 `/chatGroups`.
4. **Account Deletion (`deleteAccount`)**: Batch-deletes up to 100 docs each from `playlists`, `likedTracks`, `listeningEvents`, deletes `/usernames/{handle}`, `/tasteProfiles/{uid}`, `/userDirectory/{uid}`, `/userPreferences/{uid}`, `/users/{uid}`, and finally `deleteUser(user)`.

#### B. Personal Library, History, Taste Vector & Guest Fallback (`src/context/PlayerContext.tsx`)
- **Guest (`uid === null`)**: Reads/writes exclusively to `localStorage`:
  - `sona_local_liked_v1`, `sona_local_playlists_v1`, `sona_local_events_v1` (capped at 120 events), `sona_track_meta_cache_v1`, `sona_taste_profile_v1`, `justice_dynamic_mode_v1`, `justice_robot_mode_v1`.
  - Default playlists (`default_phonk`, `default_sad_songs`, `default_romantic_songs`, `default_english_songs`) are seeded once per `guest` or `uid` via `justice_default_playlists_seeded_v1:<uid|guest>`.
- **Signed-In (`uid !== null`)**:
  - Parallel fetch on auth change (`Promise.all`):
    - `/users/{uid}/playlists` (`where('ownerId','==',uid), orderBy('updatedAt','desc'), limit(50)`)
    - `/users/{uid}/likedTracks` (`where('userId','==',uid), limit(100)`)
    - `/users/{uid}/listeningEvents` (`where('userId','==',uid), orderBy('timestamp','desc'), limit(60)`)
    - `/tasteProfiles/{uid}` (`getDoc`)
  - Missing track metadata referenced in playlists/liked tracks is hydrated from `/api/catalogue/track/:providerId/:trackId` and cached in `localStorage`.
  - Every `recordEvent()` updates local taste vector immediately and writes `/users/{uid}/listeningEvents/{eventId}` + `/tasteProfiles/{uid}`.

#### C. Private Chat Groups, Directory & Invites (`src/context/ChatContext.tsx` + `SocialScreen.tsx`)
1. Subscribes with `onSnapshot(..., { includeMetadataChanges: true })` to `/chatGroups` (`where('memberIds', 'array-contains', uid), limit(25)`). Tracks `confirmedGroupIds` (docs where `!metadata.hasPendingWrites`) before opening subcollection listeners on `messages`, `rooms`, or `groupInvites` so optimistic local writes don't trigger transient Firestore rule denials.
2. Unread message badge state is tracked locally in `localStorage` (`justice_group_seen_v1:<uid>`).
3. Subscribes to incoming `/groupInvites` (`where('toUid', '==', uid), limit(25)`).
   - **Accepting an invite (`acceptInvite`)** uses `writeBatch`: updates `/chatGroups/{groupId}` (adding `uid` to `memberIds`, `memberUsernames`, `memberRoles`, `memberPermissions`) and updates `/groupInvites/{groupId}_{uid}` (`status: 'accepted'`). Firestore rules on `/chatGroups` verify the pending invite doc via `get(...)` before allowing self-addition!
4. Active group messages (`SocialScreen.tsx`) subscribe to `/chatGroups/{activeGroupId}/messages` (`orderBy('createdAt','desc'), limit(50)`).

#### D. Synchronized Listening Rooms (`src/context/RoomsContext.tsx`)
- **Group Rooms**: Each chat group lazily ensures two room docs (`room_1`, `room_2`) via `ensureGroupRooms(groupId)`. Listener queries `limit(2)`.
- **Public Live Rooms**: Open to guests & signed-in users via `where('visibility', '==', 'public'), limit(30)`.
- **Active Room Playback Sync (`onSnapshot` + 2s Drift Loop)**:
  1. Computes target playback second: `positionSec + (now - startedAtMs) / 1000` when `isPlaying` is true.
  2. Joins/auto-plays invoke `beforePlay()` first (arming voice/wake-word mic focus before audio starts).
  3. Every 2,000 ms, if local playback drifts `> 3.5s` from server clock, calls `syncSeek(expectedPos)`. If `expectedPos >= durationSec + 0.5`, runs `advanceRoomOnEnd` transaction to pop `queue[0]` into `currentTrack`.
- **Presence Heartbeat & Auto-Failover**:
  - Every `12_000 ms`, runs a Firestore transaction updating `activeListeners[uid].lastSeenMs = nowMs` and pruning entries older than `32_000 ms`.
  - **Live Room Host Failover**: If `hostId` is absent or stale (`> 20s` per `isLiveHostAbsentOrStale`), a verified listener promotes themselves to `hostId` (in `enterRoomTransaction` or heartbeat).
  - **Empty-Room Auto-Pause**: `leaveRoomTransaction` (also triggered on `pagehide`/`beforeunload`) computes exact stopped second and freezes `isPlaying: false` when the last listener leaves; the next joiner resumes from that timestamp (`finalizeStaleRoomIfNeeded` also freezes stale rooms seen in list snapshots).

#### E. Shared Music Search, Cache-Aside & Relational Playlists (Server + Supabase)
- `GET /api/catalogue/search`:
  1. Checks Supabase `public.songs` first (exact phrase `ilike`, normalized tokens, `tags.cs.{...}` array containment, `search_tags` trigram) — **0 YouTube quota**.
  2. Queries zero-quota providers (Audius, Internet Archive, Radio Browser, Jamendo).
  3. Calls YouTube Data API v3 (`search.list`, 100 units) **only on miss**, gated by `canConsumeYouTubeQuota` and per-query cooldown (`YOUTUBE_SEARCH_COOLDOWN_MS`), checks `.cache/youtube-music-cache.json` + client `justice_yt_music_*`, and (if `SUPABASE_CACHE_TEST_MODE=true`) runs batched Gemini/fallback `generateSongTagsWithAI` and upserts up to `SUPABASE_CACHE_MAX_SAVE` tracks into `public.songs`.
- `GET/POST/PATCH/DELETE /api/playlists/*`:
  - `POST /api/playlists/import-youtube`: Respects `YOUTUBE_PLAYLIST_SYNC_TTL_MS`, fetches `playlists.list` + `playlistItems.list`, calls `videos.list` **only** for `video_id`s missing from `public.songs`, AI-tags new songs only, upserts `playlists` (conflict on `youtube_playlist_id`), writes `playlist_items`, and optionally stores a per-user `custom_name` in `public.user_playlists` (when `Authorization: Bearer <firebaseIdToken>` is supplied).
  - `POST /api/playlists/resolve`: Scores shared `public.playlists` by title/tags/`user_playlists` aliases to fulfill natural-language playback intents without calling YouTube search.
  - `POST /api/playlists/dedupe`: Admin-only (`verifyAnalyticsAdminToken`), executes `rpc/dedupe_and_merge_catalog`.

#### F. Telemetry & Admin Analytics (`/api/analytics/*`)
- Client `trackAnalyticsEvent` (`src/lib/analytics.ts`) fires `POST /api/analytics/event` (`keepalive: true`, anonymous `justice_analytics_session_id_v1` actor ID for guests or Firebase `uid`), aggregated in server `.data/analytics.json`.
- `GET /api/analytics/summary` (`AdminScreen.tsx`) requires `Authorization: Bearer <firebaseIdToken>`, passes `verifyAnalyticsAdminToken`, and combines `.data/analytics.json` + Supabase `rpc/get_catalog_storage_and_stats` + YouTube quota summary.

---

### 4.3 PWA Caching & Offline Behavior (`vite.config.ts`)
- Configured with `vite-plugin-pwa` (`registerType: 'autoUpdate'`).
- **Critical**: `navigateFallbackDenylist: [/^\/api\//]` ensures Service Worker navigation caching never intercepts Express API endpoints.
- Static assets (`js, css, html, ico, png, svg, woff, woff2`) are precached; Google Fonts use `CacheFirst` (365-day expiration).

---

## 5. Fresh Project Setup Checklist

Follow these steps in exact order to stand up a clean copy on brand-new Firebase and Supabase projects:

### Step 1: Create & Configure Firebase Project
1. Go to [Firebase Console](https://console.firebase.google.com/) and create a new project.
2. Register a **Web App** in **Project Settings → General** and copy `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`, and `measurementId`.
3. Enable **Authentication → Sign-in method → Google**. Set a support email and save.
4. Under **Authentication → Settings → Authorized domains**, add `localhost` and your production domain(s) (e.g. `<your-app>.onrender.com`).
5. Create a **Firestore Database**:
   - Either use the `(default)` database or create a named database (update `VITE_FIREBASE_DATABASE_ID` / `firebase-applet-config.json` to match!).
   - Choose your region (e.g., `nam5` or `us-central1`) and **Production mode** (locked down by default).
6. Deploy security rules from `/firestore.rules`:
   - Paste `/firestore.rules` into **Firestore → Rules** and click **Publish**, OR run `firebase deploy --only firestore:rules`.
7. **If using Firestore Standard Edition**: Deploy `/firestore.indexes.json` (Section 2.4) via `firebase deploy --only firestore:indexes`, or create the two composite indexes manually in **Firestore → Indexes**:
   - Collection `playlists` (Collection scope): `ownerId` Ascending, `updatedAt` Descending.
   - Collection `listeningEvents` (Collection scope): `userId` Ascending, `timestamp` Descending.
8. Create at least one user profile with username `admin` or `lkg` (case-insensitive) via the Profile UI if you need access to the Admin Analytics screen and catalog merge/dedupe controls.

### Step 2: Create & Configure Supabase Project
1. Create a new project in [Supabase Dashboard](https://supabase.com/dashboard).
2. Open **SQL Editor → New query** and run `supabase/migrations/001_relational_playlists.sql` in full.
3. Open another query and run `supabase/migrations/002_canonical_names_dedupe_and_admin_rpc.sql` in full.
4. Verify in **Database → Tables** that all 6 tables exist (`songs`, `playlists`, `playlist_items`, `user_playlists`, `youtube_quota_logs`, `catalog_maintenance_logs`), RLS is enabled on all 6, and `pg_trgm` / `pgcrypto` extensions are active.
5. From **Project Settings → API**, copy:
   - Project URL → `SUPABASE_URL`
   - Publishable/Anon key → `SUPABASE_PUBLISHABLE_KEY`
   - Secret/`service_role` key → `SUPABASE_SECRET_KEY` (keep strictly server-side!).

### Step 3: Provision External API Keys
1. **Gemini API Key** (`GEMINI_API_KEY` or `MUSIC_API_KEY`) from Google AI Studio for AI assistant + automatic song tagging.
2. **YouTube Data API v3 Key** (`YOUTUBE_API_KEY`) from Google Cloud Console (enable *YouTube Data API v3*) for music search fallback and playlist imports.
3. *(Optional)* **Jamendo Client ID** (`JAMENDO_CLIENT_ID`) from Jamendo Developer Portal.

### Step 4: Configure Environment & Config Files
1. **Critical Gotcha (`__LOCAL_FIREBASE_CONFIG__`)**:
   - `vite.config.ts` bundles `/firebase-applet-config.json` into `__LOCAL_FIREBASE_CONFIG__` whenever that file exists on disk, and `src/lib/firebase.ts` gives `__LOCAL_FIREBASE_CONFIG__` **priority over `VITE_FIREBASE_*`**.
   - **Action**: If deploying with `.env` / Render env vars pointing to a **new** Firebase project, either update `/firebase-applet-config.json` with the new project's web config OR delete `/firebase-applet-config.json` locally so `VITE_FIREBASE_*` and `FIREBASE_*` take effect!
2. Populate `.env` (or hosting provider environment variables) using `.env.example` as the template:
   - Client (`VITE_FIREBASE_*`): `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_DATABASE_ID`.
   - Server Supabase: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_CACHE_TEST_MODE="true"` (to populate catalog on search misses), `SUPABASE_CACHE_MAX_SAVE="5"`.
   - Server APIs & Quota: `GEMINI_API_KEY`, `YOUTUBE_API_KEY`, `YOUTUBE_DAILY_QUOTA_CAP="8000"`, `YOUTUBE_SEARCH_DAILY_CAP="2500"`, `YOUTUBE_SEARCH_COOLDOWN_MS="15000"`, `YOUTUBE_PLAYLIST_SYNC_TTL_MS="21600000"`.

### Step 5: Build, Run & Verify
1. Install dependencies & build:
   ```bash
   npm install
   npm run build
   npm start
   ```
2. Check `/api/health`: confirm `ok: true`, `firebaseConfigured: true`, `geminiConfigured: true`.
3. Open the app, click **Sign in with Google**, and confirm:
   - `/users/{uid}`, `/usernames/{usernameLower}`, `/userPreferences/{uid}`, and `/userDirectory/{uid}` are created in the target Firestore database.
   - Playlists and history load with zero index errors in browser DevTools.
4. Search for a song or import a YouTube playlist in Discover/Admin and confirm new rows appear in Supabase `public.songs` and `public.playlists`.
5. If signed in as `@admin` or `@lkg`, open the **Admin** screen to verify `/api/analytics/summary` passes RS256 token verification and renders live Supabase table sizes & YouTube quota logs.
