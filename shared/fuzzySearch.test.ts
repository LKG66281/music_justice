import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFuzzyMatchScore,
  computePlaylistOverlap,
  damerauLevenshtein,
  derivePlaylistRemixClassification,
  extractYouTubePlaylistId,
  normalizeFuzzyText,
  tokenFuzzySimilarity,
} from './fuzzySearch.ts';

test('normalizeFuzzyText strips noise tags, brackets, and punctuation', () => {
  assert.equal(
    normalizeFuzzyText('Jo Tum Mere Ho (Official Video) [4K]'),
    'jo tum mere ho',
  );
  assert.equal(
    normalizeFuzzyText('Kalyani - Lyrics Video (HD)'),
    'kalyani',
  );
});

test('damerauLevenshtein counts adjacent transposition as 1 edit', () => {
  assert.equal(damerauLevenshtein('kalyani', 'kalynai'), 1);
  assert.equal(damerauLevenshtein('mere', 'mere'), 0);
  assert.equal(damerauLevenshtein('kahan', 'khan'), 1);
});

test('tokenFuzzySimilarity handles typos, prefixes, and consonant skeletons', () => {
  assert.ok(tokenFuzzySimilarity('kalya', 'kalyani') >= 0.85);
  assert.ok(tokenFuzzySimilarity('tm', 'tum') >= 0.8);
  assert.ok(tokenFuzzySimilarity('mre', 'mere') >= 0.8);
  assert.ok(tokenFuzzySimilarity('khan', 'kahan') >= 0.75);
  assert.ok(tokenFuzzySimilarity('xyzq', 'kalyani') < 0.3);
});

test('computeFuzzyMatchScore matches misspelled and partial YouTube-style queries', () => {
  const joTum = {
    title: 'Anuv Jain - Jo Tum Mere Ho (Official Video)',
    songName: 'Jo Tum Mere Ho',
    artist: 'Anuv Jain',
    tags: ['hindi', 'indie', 'sad'],
  };

  for (const query of ['jo tum meray ho', 'jo tm mre ho', 'jotummereho', 'jo tum mere']) {
    const res = computeFuzzyMatchScore(query, joTum);
    assert.equal(res.isMatch, true, `Expected "${query}" to match Jo Tum Mere Ho (score=${res.score})`);
    assert.ok(res.score >= 52, `Expected strong score for "${query}", got ${res.score}`);
  }

  const kalyani = {
    title: 'Kalyani (Full Audio)',
    songName: 'Kalyani',
    artist: 'Shreya Ghoshal',
  };
  assert.equal(computeFuzzyMatchScore('klyani', kalyani).isMatch, true);

  const tuHaiKahan = {
    title: 'AUR - Tu Hai Kahan (Official Music Video)',
    songName: 'Tu Hai Kahan',
    artist: 'AUR',
  };
  assert.equal(computeFuzzyMatchScore('tu hai khan', tuHaiKahan).isMatch, true);

  // Unrelated query should NOT match
  assert.equal(computeFuzzyMatchScore('heavy metal guitar solo', joTum).isMatch, false);
});

test('computePlaylistOverlap detects near-duplicate playlists accurately', () => {
  // High Jaccard overlap (4/5 = 0.80 >= 0.78)
  const nearDup = computePlaylistOverlap(
    ['v1', 'v2', 'v3', 'v4'],
    ['v1', 'v2', 'v3', 'v4', 'v5'],
  );
  assert.equal(nearDup.isNearDuplicate, true);
  assert.equal(nearDup.sharedCount, 4);
  assert.ok(nearDup.jaccard >= 0.78);

  // High containment (subset playlist: 3/3 = 1.0 >= 0.85, minShared >= 2)
  const subset = computePlaylistOverlap(
    ['v1', 'v2', 'v3'],
    ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'],
  );
  assert.equal(subset.isNearDuplicate, true);
  assert.equal(subset.containment, 1);

  // Single-song exact match
  assert.equal(computePlaylistOverlap(['v1'], ['v1']).isNearDuplicate, true);

  // Distinct playlists should NOT merge
  const distinct = computePlaylistOverlap(
    ['v1', 'v2', 'v3', 'v4'],
    ['v1', 'v5', 'v6', 'v7'],
  );
  assert.equal(distinct.isNearDuplicate, false);
  assert.equal(distinct.sharedCount, 1);

  // Empty playlist should NOT merge
  assert.equal(computePlaylistOverlap([], ['v1', 'v2']).isNearDuplicate, false);
});

test('extractYouTubePlaylistId parses URLs and raw IDs while rejecting 11-char video IDs', () => {
  assert.equal(
    extractYouTubePlaylistId('https://www.youtube.com/playlist?list=PL1234567890abcdef'),
    'PL1234567890abcdef',
  );
  assert.equal(
    extractYouTubePlaylistId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_abc123def456'),
    'OLAK5uy_abc123def456',
  );
  assert.equal(
    extractYouTubePlaylistId('PL_TestPlaylistId_99'),
    'PL_TestPlaylistId_99',
  );
  // 11-char video IDs must be rejected
  assert.equal(extractYouTubePlaylistId('dQw4w9WgXcQ'), null);
  assert.equal(extractYouTubePlaylistId(''), null);
  assert.equal(extractYouTubePlaylistId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), null);
});

test('derivePlaylistRemixClassification returns normal, remix, or semi deterministically', () => {
  assert.equal(derivePlaylistRemixClassification([]), 'normal');
  assert.equal(derivePlaylistRemixClassification(['normal', 'normal']), 'normal');
  assert.equal(derivePlaylistRemixClassification(['remix', 'remix']), 'remix');
  assert.equal(derivePlaylistRemixClassification(['normal', 'remix']), 'semi');
  assert.equal(derivePlaylistRemixClassification(['normal', 'normal', 'remix']), 'semi');
});
