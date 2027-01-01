import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createYtDlpHealthTracker,
  encodeAndroidYtDlpQuery,
  isValidHttpsStreamUrl,
  stripTrackTitleNoise,
} from './androidYtDlpBridge.ts';

test('stripTrackTitleNoise removes bracketed/parenthetical noise while preserving title', () => {
  assert.equal(stripTrackTitleNoise('Blinding Lights [Official Video]'), 'Blinding Lights');
  assert.equal(stripTrackTitleNoise('Kesariya (From "Brahmastra")'), 'Kesariya');
  assert.equal(stripTrackTitleNoise('Midnight City'), 'Midnight City');
});

test('encodeAndroidYtDlpQuery formats structured kova_q payload', () => {
  const encoded = encodeAndroidYtDlpQuery({
    query: 'Blinding Lights The Weeknd',
    title: 'Blinding Lights [Official Audio]',
    artist: 'The Weeknd',
    durationSec: 200.4,
  });
  assert.ok(encoded.startsWith('kova_q::'));
  const parsed = JSON.parse(encoded.slice('kova_q::'.length));
  assert.equal(parsed.title, 'Blinding Lights');
  assert.equal(parsed.artist, 'The Weeknd');
  assert.equal(parsed.durationSec, 200);
});

test('isValidHttpsStreamUrl only permits valid https URLs', () => {
  assert.equal(isValidHttpsStreamUrl('https://rr1---sn.googlevideo.com/videoplayback?id=1'), true);
  assert.equal(isValidHttpsStreamUrl('http://insecure.example.com/audio.mp3'), false);
  assert.equal(isValidHttpsStreamUrl('javascript:alert(1)'), false);
  assert.equal(isValidHttpsStreamUrl(''), false);
});

test('createYtDlpHealthTracker cools down after consecutive failures and immediately on signature errors', () => {
  const tracker = createYtDlpHealthTracker({ cooldownMs: 10_000, maxConsecutiveFailures: 2 });
  assert.equal(tracker.canAttempt(1000), true);

  tracker.recordFailure('timeout', 1000);
  assert.equal(tracker.canAttempt(1100), true);

  tracker.recordFailure('timeout', 2000);
  assert.equal(tracker.canAttempt(5000), false);
  assert.equal(tracker.canAttempt(12_001), true);

  tracker.recordSuccess();
  assert.equal(tracker.getState().failureCount, 0);

  tracker.recordFailure('nsig signature extraction failed', 20_000);
  assert.equal(tracker.canAttempt(21_000), false);

  tracker.reset();
  tracker.setRemoteEnabled(false);
  assert.equal(tracker.canAttempt(100_000), false);
});
