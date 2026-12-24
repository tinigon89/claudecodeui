import assert from 'node:assert/strict';
import test from 'node:test';

import { createOutsideEndingReader } from '@/modules/assistant/services/assistant-outside-ending.service.js';

/** A reader that sees the given endings one after another, then the last one forever. */
function createReader(...endings: Array<'replied' | 'failed' | 'interrupted' | 'unfinished'>) {
  const seen = { reads: 0, isOpen: false };
  const read = createOutsideEndingReader({
    readTurnEnding: async () => endings[Math.min(seen.reads++, endings.length - 1)],
    isStillOpen: async () => seen.isOpen,
    retryDelayMs: 1,
  });
  return { read, seen };
}

test('a reply is completed, an error is failed, an interruption is stopped', async () => {
  assert.equal(await createReader('replied').read('a'), 'completed');
  assert.equal(await createReader('failed').read('a'), 'failed');
  assert.equal(await createReader('interrupted').read('a'), 'stopped');
});

test('a reply written a moment after the turn ended still counts', async () => {
  const { read, seen } = createReader('unfinished', 'unfinished', 'replied');
  assert.equal(await read('a'), 'completed');
  assert.equal(seen.reads, 3);
});

test('a turn cut short is failed when its process is gone', async () => {
  assert.equal(await createReader('unfinished').read('a'), 'failed');
});

test('a turn cut short in a terminal that is still open was stopped by the user', async () => {
  // Stopped before Claude wrote anything, the CLI leaves no note of it.
  const { read, seen } = createReader('unfinished');
  seen.isOpen = true;
  assert.equal(await read('a'), 'stopped');
  assert.equal(seen.reads, 5, 'the reply may still be on its way');
});

test('a session without a transcript is taken as completed', async () => {
  const read = createOutsideEndingReader({ readTurnEnding: async () => null, isStillOpen: async () => false, retryDelayMs: 1 });
  assert.equal(await read('a'), 'completed');
});
