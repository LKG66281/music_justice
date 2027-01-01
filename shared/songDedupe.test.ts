import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dedupeTracksBySongIdentity,
  getProviderPriority,
  getSongIdentityKey,
  normalizeSongIdentityPart,
  sortTracksByProviderPriority,
} from './songDedupe.ts';

test('normalizeSongIdentityPart strips official video/audio/bracket noise', () => {
  assert.equal(
    normalizeSongIdentityPart('Believer (Official Music Video) [4K]'),
    'believer',
  );
  assert.equal(
    normalizeSongIdentityPart('Believer (Official Audio)'),
    'believer',
  );
  assert.equal(
    normalizeSongIdentityPart('Song Name ft. Guest Artist'),
    'song name',
  );
});

test('getSongIdentityKey matches same song across video ids and keeps versions distinct', () => {
  const normalA = getSongIdentityKey({
    title: 'Blinding Lights (Official Video)',
    artist: 'The Weeknd - Topic',
  });
  const normalB = getSongIdentityKey({
    title: 'Blinding Lights (Official Audio)',
    artist: 'The Weeknd',
  });
  const slowed = getSongIdentityKey({
    title: 'Blinding Lights (Slowed + Reverb)',
    artist: 'The Weeknd',
  });

  assert.equal(normalA, normalB);
  assert.notEqual(normalA, slowed);
});

test('dedupeTracksBySongIdentity keeps YouTube over SoundCloud/Deezer and merges tags', () => {
  const tracks = [
    {
      id: 'dz_1',
      providerId: 'deezer',
      title: 'Believer',
      artist: 'Imagine Dragons',
      durationSec: 204,
      tags: ['pop', 'Workout'],
      isRemix: false,
    },
    {
      id: 'sc_2',
      providerId: 'soundcloud',
      title: 'Believer (Official Audio)',
      artist: 'Imagine Dragons',
      durationSec: 204,
      tags: ['rock', 'workout'],
      description: 'Longer description from SoundCloud upload',
    },
    {
      id: 'ytm-abc12345678',
      providerId: 'youtube',
      title: 'Believer (Official Music Video)',
      artist: 'Imagine DragonsVEVO',
      durationSec: 204,
      tags: ['hit'],
      youtubeVideoId: 'abc12345678',
    },
  ];

  const deduped = dedupeTracksBySongIdentity(tracks);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].providerId, 'youtube');
  assert.equal(deduped[0].id, 'ytm-abc12345678');
  assert.deepEqual(deduped[0].tags, ['hit', 'pop', 'rock', 'workout']);
  assert.equal(deduped[0].description, 'Longer description from SoundCloud upload');
});

test('sortTracksByProviderPriority ranks YouTube #1, SoundCloud #2, and others after', () => {
  assert.ok(getProviderPriority('youtube') < getProviderPriority('soundcloud'));
  assert.ok(getProviderPriority('soundcloud') < getProviderPriority('jiosaavn'));
  assert.ok(getProviderPriority('jiosaavn') < getProviderPriority('deezer'));

  const sorted = sortTracksByProviderPriority([
    { id: 'dz-1', providerId: 'deezer' },
    { id: 'sc-1', providerId: 'soundcloud' },
    { id: 'js-1', providerId: 'jiosaavn' },
    { id: 'yt-1', providerId: 'youtube' },
    { id: 'sc-2', providerId: 'soundcloud' },
    { id: 'yt-2', providerId: 'youtube' },
  ]);

  assert.deepEqual(
    sorted.map((t) => t.id),
    ['yt-1', 'yt-2', 'sc-1', 'sc-2', 'js-1', 'dz-1'],
  );
});
