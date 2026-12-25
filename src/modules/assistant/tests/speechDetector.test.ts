import assert from 'node:assert/strict';

import { test } from 'vitest';

import { createSpeechDetector } from '@/modules/assistant/utils/speechDetector';

/** Feeds `[level, duration]` steps every 50 ms and gives when each state first came. */
const run = (steps: Array<[level: number, ms: number]>) => {
  const detector = createSpeechDetector();
  const first: Record<string, number> = {};
  let now = 0;
  for (const [level, ms] of steps) {
    for (const end = now + ms; now < end; now += 50) {
      const state = detector.feed(level, now);
      first[state] ??= now;
      if (state === 'ended') return first;
    }
  }
  return first;
};

test('talking is noticed at once and ends after a pause, not after a breath', () => {
  const first = run([[0.002, 1000], [0.1, 1000], [0.002, 700], [0.1, 1000], [0.002, 5000]]);
  assert.ok(first.speaking >= 1200 && first.speaking <= 1400, String(first.speaking));
  assert.ok(first.ended >= 4900 && first.ended <= 5200, String(first.ended));
});

test('a click, a silent room and a steady fan are not talking', () => {
  assert.equal(run([[0.002, 500], [0.3, 100], [0.002, 3000]]).speaking, undefined);
  assert.equal(run([[0, 60_000]]).speaking, undefined);
  assert.equal(run([[0.009, 60_000]]).speaking, undefined);
});

test('a voice stands out from a noisy room', () => {
  const first = run([[0.01, 20_000], [0.12, 1000], [0.01, 3000]]);
  assert.ok(first.speaking > 20_000 && first.ended > first.speaking);
});

test('somebody who never stops is cut off after a minute', () => {
  assert.ok(run([[0.2, 90_000]]).ended <= 61_000);
});
