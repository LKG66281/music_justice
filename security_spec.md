# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Global Default Deny**: Any path not explicitly matched is denied for both read and write.
2. **Verified Identity**: All mutations and private reads require `request.auth != null && request.auth.token.email_verified == true` (`isVerified()`).
3. **Owner Isolation**: `/users/{userId}`, `/users/{userId}/playlists/*`, `/users/{userId}/likedTracks/*`, `/users/{userId}/listeningEvents/*`, `/userPreferences/{userId}`, and `/tasteProfiles/{userId}` can only be read/written by `request.auth.uid == userId` (analytics admins `admin`/`lkg` may read `/users/{userId}` and `/analytics/{docId}`).
4. **Path & Payload Hardening**: Every single-doc `get`, `create`, `update`, and `delete` enforces `isValidId(...)` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars), and every string/list/map enforces strict `.size()` bounds.
5. **Handle Uniqueness**: `/usernames/{username}` allows `get` only (`list: false`), immutable once created, and deletable only by the owning `uid`.
6. **Master Gate Membership**: `/chatGroups/{groupId}/messages/*` and `/chatGroups/{groupId}/rooms/*` require current membership on the parent `/chatGroups/{groupId}` doc.
7. **Deterministic Invites**: `/groupInvites/{inviteId}` requires `inviteId == groupId + '_' + toUid`, and only group members can invite others (never self-invite). Recipients can only transition `status` from `'pending'` to `'accepted' | 'declined'`.
8. **Temporal Integrity & Immutability**: `createdAt` must equal `request.time` on create and remain equal to `resource.data.createdAt` on update; `updatedAt` must equal `request.time` on create and update.

## 2. The "Dirty Dozen" Attack Payloads
1. **Shadow field injection on `/users/{uid}`**: adding `isAdmin: true` on profile create/update → rejected by `hasOnly(...)`.
2. **Unverified email spoofing**: `request.auth.token.email_verified = false` claiming admin email → rejected by `isVerified()`.
3. **UID impersonation on `/users/{uid}/playlists/{pid}`**: `ownerId: "victim_uid"` → rejected by `data.ownerId == expectedOwnerId`.
4. **Unbounded ID poisoning**: doc ID length `> 128` chars or containing spaces/symbols → rejected by `isValidId()`.
5. **Backdated timestamp**: `createdAt: "2020-01-01T00:00:00Z"` → rejected by `incoming().createdAt == request.time`.
6. **Username scraping**: `list` query on `/usernames` → rejected by `allow list: if false`.
7. **Direct profile PII/preferences read by another user**: `get /userPreferences/{otherUid}` → rejected by `isOwner(userId)`.
8. **Non-member chat group message write**: `create /chatGroups/{gid}/messages/{mid}` by non-member → rejected by `isGroupMember(groupId)`.
9. **Self-joining chat group without pending invite**: adding own UID to `/chatGroups/{gid}.memberIds` with no pending `/groupInvites/{gid}_{uid}` → rejected by `exists(...) && get(...).data.status == 'pending'`.
10. **Invite state shortcut**: recipient changing `role: "admin"` while accepting invite → rejected by `affectedKeys().hasOnly(['status', 'updatedAt'])`.
11. **Value poisoning on `/tasteProfiles/{uid}`**: extra key or score `> 500` → rejected by `isValidTasteProfile()`.
12. **Client write to `/analytics/{docId}`**: `create` or `update` by any user including admin → rejected by `allow write: if false`.
