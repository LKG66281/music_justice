import assert from 'node:assert/strict';
import test from 'node:test';
import { computeRoomPlaybackPosition, LocalSocialStore, sanitizeHandle } from './socialStore.ts';

test('sanitizeHandle normalizes @handles cleanly', () => {
  assert.equal(sanitizeHandle('@DJ_Kova 2026!'), 'dj_kova_2026');
  assert.equal(sanitizeHandle('  Priya__Vibes  '), 'priya_vibes');
});

test('LocalSocialStore handles user signup, chat group, messages, invites, and listening rooms', () => {
  const store = new LocalSocialStore(null); // pure in-memory for tests
  const { profile: host } = store.signInOrCreateUser({ displayName: 'Karan', username: 'karan_dj' });
  const { profile: friend } = store.signInOrCreateUser({ displayName: 'Riya', username: 'riya_music' });

  assert.equal(store.isUsernameAvailable('karan_dj').status, 'taken');
  assert.equal(store.isUsernameAvailable('karan_dj', host.uid).status, 'available');

  const { group } = store.createGroup({
    ownerUid: host.uid,
    name: 'Night Squad',
    description: 'Late night music sessions',
    usernames: ['priya_vibes'],
  });
  assert.equal(group.memberIds.length, 2);

  const invite = store.sendInvite({
    groupId: group.id,
    fromUid: host.uid,
    toUid: friend.uid,
    role: 'member',
    permissions: { canInvite: false, canManageRooms: true, canRemoveMembers: false },
  });
  assert.equal(store.listInvitesForUser(friend.uid).length, 1);
  store.respondToInvite(invite.id, friend.uid, true);
  assert.equal(store.listGroupsForUser(friend.uid).length, 1);

  const msg = store.sendGroupMessage({
    groupId: group.id,
    senderUid: host.uid,
    text: 'Check this track out!',
    sharedTrack: {
      id: 't1',
      title: 'Kesariya',
      artist: 'Arijit Singh',
      providerId: 'jiosaavn',
      providerTrackId: '1',
      availability: 'full',
      durationSec: 268,
    },
  });
  assert.equal(msg.sharedTrack?.title, 'Kesariya');
  assert.equal(store.listGroupMessages(group.id).length, 1);

  // Private group room queue + playback clock
  const target = { kind: 'group' as const, groupId: group.id, roomId: 'room_1' as const };
  store.joinOrHeartbeatRoom(target, host.uid);
  const { room: afterEnqueue, startedPlaying } = store.mutateRoom(target, host.uid, {
    op: 'enqueue',
    track: msg.sharedTrack,
  });
  assert.equal(startedPlaying, true);
  assert.equal(afterEnqueue.isPlaying, true);
  assert.equal(afterEnqueue.currentTrack?.title, 'Kesariya');

  const advancedPos = computeRoomPlaybackPosition(afterEnqueue, (afterEnqueue.startedAtMs || 0) + 15_000);
  assert.ok(advancedPos >= 14.9 && advancedPos <= 15.1);

  // Leave last listener -> auto-freezes room playback
  store.leaveRoom(target, host.uid);
  const [room1] = store.getGroupRooms(group.id, host.uid);
  assert.equal(room1.isPlaying, false);

  // Public live rooms start seeded with 1 open studio room
  const liveList = store.listLiveRooms();
  assert.ok(liveList.length >= 1);
});
