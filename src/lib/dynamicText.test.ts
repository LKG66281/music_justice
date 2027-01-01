import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCharOffsets,
  DYNAMIC_TEXT_ANIMATIONS,
  pickRandomTextAnimation,
  shouldAnimatePerCharacter,
} from './dynamicText.ts';

test('pickRandomTextAnimation selects valid animation preset across [0, 1)', () => {
  assert.equal(pickRandomTextAnimation(() => 0), DYNAMIC_TEXT_ANIMATIONS[0]);
  assert.equal(pickRandomTextAnimation(() => 0.21), DYNAMIC_TEXT_ANIMATIONS[1]);
  assert.equal(pickRandomTextAnimation(() => 0.99), DYNAMIC_TEXT_ANIMATIONS[DYNAMIC_TEXT_ANIMATIONS.length - 1]);
});

test('shouldAnimatePerCharacter splits short titles for rain/scatter/drop and skips long text', () => {
  assert.equal(shouldAnimatePerCharacter('Kesariya', 'rain'), true);
  assert.equal(shouldAnimatePerCharacter('Starboy', 'scatter'), true);
  assert.equal(shouldAnimatePerCharacter('Starboy', 'iris'), false);
  assert.equal(shouldAnimatePerCharacter('A'.repeat(60), 'rain'), false);
  assert.equal(shouldAnimatePerCharacter('', 'rain'), false);
});

test('buildCharOffsets produces negative sky-drop dy for rain and alternating dx for scatter', () => {
  const rain = buildCharOffsets(6, 'rain', 42);
  assert.equal(rain.length, 6);
  for (const ch of rain) {
    assert.ok(ch.dy < 0, 'rain characters should fall from above');
    assert.ok(ch.delayMs >= 0 && ch.delayMs <= 340);
  }

  const scatter = buildCharOffsets(4, 'scatter', 7);
  assert.ok(scatter[0].dx < 0);
  assert.ok(scatter[1].dx > 0);
});
