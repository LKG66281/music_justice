import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dedupeTracksBySongIdentity,
  extractNormalizedSongRecord,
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

test('dedupeTracksBySongIdentity is provider-neutral, picks richest metadata, and merges tags', () => {
  const tracks = [
    {
      id: 'dz_1',
      providerId: 'deezer',
      title: 'Believer',
      artist: 'Imagine Dragons',
      durationSec: 204,
      tags: ['pop', 'Workout'],
      isRemix: false,
      availability: 'preview',
    },
    {
      id: 'sc_2',
      providerId: 'soundcloud',
      title: 'Believer (Official Audio)',
      artist: 'Imagine Dragons',
      durationSec: 204,
      artworkUrl: 'https://example.com/believer.jpg',
      tags: ['rock', 'workout'],
      description: 'Longer description from SoundCloud upload',
      availability: 'full',
    },
    {
      id: 'ytm-abc12345678',
      providerId: 'youtube',
      title: 'Believer (Official Music Video)',
      artist: 'Imagine DragonsVEVO',
      durationSec: 0,
      tags: ['hit'],
      youtubeVideoId: 'abc12345678',
      availability: 'embed_only',
    },
  ];

  const deduped = dedupeTracksBySongIdentity(tracks);
  assert.equal(deduped.length, 1);
  // Winner is chosen by metadata richness & direct playability — NOT hardcoded provider priority
  assert.equal(deduped[0].providerId, 'soundcloud');
  assert.equal(deduped[0].id, 'sc_2');
  assert.deepEqual(deduped[0].tags, ['hit', 'pop', 'rock', 'workout']);
  assert.equal(deduped[0].description, 'Longer description from SoundCloud upload');
});

test('sortTracksByProviderPriority is neutral and preserves caller relevance order', () => {
  assert.equal(getProviderPriority('youtube'), 0);
  assert.equal(getProviderPriority('soundcloud'), 0);
  assert.equal(getProviderPriority('jiosaavn'), 0);
  assert.equal(getProviderPriority('deezer'), 0);

  const input = [
    { id: 'dz-1', providerId: 'deezer' },
    { id: 'sc-1', providerId: 'soundcloud' },
    { id: 'js-1', providerId: 'jiosaavn' },
    { id: 'yt-1', providerId: 'youtube' },
    { id: 'sc-2', providerId: 'soundcloud' },
    { id: 'yt-2', providerId: 'youtube' },
  ];

  const sorted = sortTracksByProviderPriority(input);
  assert.deepEqual(
    sorted.map((t) => t.id),
    input.map((t) => t.id),
  );
});

test('extractNormalizedSongRecord normalizes metadata and derives canonical key', () => {
  const rec = extractNormalizedSongRecord({
    videoId: 'W0DM5lcj6mw',
    title: 'Believer (Official Music Video)',
    artistName: 'Imagine Dragons - Topic',
    description: 'Official video\nfor Believer',
    durationSec: 204.4,
    tags: ['Rock', 'workout', 'rock'],
  });

  assert.ok(rec);
  assert.equal(rec.video_id, 'W0DM5lcj6mw');
  assert.equal(rec.duration_sec, 204);
  assert.equal(rec.version, 'normal');
  assert.equal(rec.is_remix, false);
  assert.ok(rec.canonical_key && rec.canonical_key.includes('believer'));
  assert.deepEqual(rec.tags, ['rock', 'workout']);
});
