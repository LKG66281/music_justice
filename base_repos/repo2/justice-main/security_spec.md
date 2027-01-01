# Justice Social, Listening Rooms & Library Security Specification

## Data Invariants
1. **Strict Owner Isolation**: Every document under `/users/{userId}`, `/userPreferences/{userId}`, `/users/{userId}/playlists/*`, `/users/{userId}/likedTracks/*`, `/users/{userId}/listeningEvents/*`, and `/tasteProfiles/{userId}` is readable and writable only by the verified authenticated owner matching `userId`.
2. **No PII Exposure**: Email addresses, phone numbers, and tokens are never stored in Firestore profile documents, chat groups, private listening rooms, or public live rooms.
3. **Unique Username Integrity**: `/usernames/{username}` enforces `^[a-z0-9_]{3,30}$`, forbids `list` queries, and forbids reassignment or deletion by any non-owner.
4. **Private Group Room Isolation**: `/chatGroups/{groupId}/rooms/{roomId}` permits only `room_1` and `room_2` and enforces `isGroupMember(groupId)` on every read and write.
5. **Public Live Room Zero-PII & Collaborative Guard**: `/liveRooms/{roomId}` and `/liveRooms/{roomId}/messages/{messageId}` require `visibility == 'public'` for reads/queries, `isVerified()` for all mutations, immutable `hostId`/`createdAt`, bounded `queue` (`<= 25`), and strict server timestamps (`request.time`) on `updatedAt` and `startedAt` changes.
6. **Temporal, Key & Array Integrity**: All `createdAt`, `updatedAt`, and `timestamp` fields equal `request.time`. All creates enforce `hasAll` and `hasOnly`. All updates enforce `isValid[Entity](incoming())` and `affectedKeys().hasOnly(...)`.

## Dirty Dozen Adversarial Payloads (All Must Return `PERMISSION_DENIED`)
1. Unauthenticated read of `/users/alice`.
2. Unverified token write (`email_verified: false`) to `/users/alice` or `/liveRooms/r1`.
3. Cross-user read of `/users/bob/listeningEvents` by `alice`.
4. Shadow field injection `{ ...validUserProfile, role: "admin" }` on `/users/alice` create.
5. Cross-owner spoofing `{ ownerId: "bob" }` inside `/users/alice/playlists/p1`.
6. Client-forged timestamp `{ createdAt: "2020-01-01T00:00:00Z" }` on playlist or room create.
7. Oversized ID path poisoning `/users/alice/playlists/<150-char-id>`.
8. Non-member reading or writing `/chatGroups/g1/rooms/room_1`.
9. Group member creating `/chatGroups/g1/rooms/room_3` (slot poisoning outside `room_1` / `room_2`).
10. Hijacking `hostId` during update on `/liveRooms/r1`.
11. Unbounded queue attack injecting 40 items into `/liveRooms/r1.queue`.
12. Deleting another user's `/liveRooms/r1` or `/liveRooms/r1/messages/m1` without host ownership.
