import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareSemver,
  isVersionBelowMinimum,
  isVersionGateExemptPath,
  normalizeSemver,
  sanitizeUpdateUrl,
} from './versionGate';

test('normalizeSemver handles v prefixes, short versions, and prereleases', () => {
  assert.equal(normalizeSemver('v1.2.3'), '1.2.3');
  assert.equal(normalizeSemver('1.4'), '1.4.0');
  assert.equal(normalizeSemver('2'), '2.0.0');
  assert.equal(normalizeSemver('v1.0.0-beta.2+build9'), '1.0.0-beta.2');
  assert.equal(normalizeSemver('invalid'), null);
});

test('compareSemver orders stable and prerelease versions properly', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('0.9.9', '1.0.0'), -1);
  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0-beta.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.1'), 1);
});

test('isVersionBelowMinimum enforces minimum version strictly', () => {
  assert.equal(isVersionBelowMinimum('0.9.5', '1.0.0'), true);
  assert.equal(isVersionBelowMinimum('1.0.0', '1.0.0'), false);
  assert.equal(isVersionBelowMinimum('1.2.0', '1.0.0'), false);
  assert.equal(isVersionBelowMinimum('not-semver', '1.0.0'), false);
});

test('isVersionGateExemptPath exempts config and health endpoints only', () => {
  assert.equal(isVersionGateExemptPath('/api/client-config'), true);
  assert.equal(isVersionGateExemptPath('/api/health'), true);
  assert.equal(isVersionGateExemptPath('/api/providers/status'), true);
  assert.equal(isVersionGateExemptPath('/api/catalogue/trending'), false);
  assert.equal(isVersionGateExemptPath('/api/social/live-rooms'), false);
  assert.equal(isVersionGateExemptPath('/assets/index.js'), true);
});

test('sanitizeUpdateUrl accepts https URLs only', () => {
  assert.equal(sanitizeUpdateUrl('https://example.com/app.apk'), 'https://example.com/app.apk');
  assert.equal(sanitizeUpdateUrl('http://example.com/app.apk'), null);
  assert.equal(sanitizeUpdateUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUpdateUrl(''), null);
});
