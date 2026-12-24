import assert from 'node:assert/strict';
import test from 'node:test';

import { createLastReplyReader } from '@/modules/assistant/services/assistant-last-reply.service.js';

type Message = { kind: string; role?: string; content?: string; parentToolUseId?: string };
const said = (content: string): Message => ({ kind: 'text', role: 'assistant', content });
const asked = (content: string): Message => ({ kind: 'text', role: 'user', content });

/** `pages`: what the transcript holds at each read; the last one stays. */
const reader = (options: { run?: { completedAt: number | null; events: Message[] }; pages?: Message[][]; now?: number }) => {
  const reads = { count: 0 };
  const pages = options.pages ?? [[]];
  const read = createLastReplyReader({
    getRun: () => options.run,
    readTranscript: async () => pages[Math.min(reads.count++, pages.length - 1)],
    now: () => options.now ?? 1000,
    retryDelayMs: 1,
  });
  return { read, reads };
};

test('a run that just ended is read from memory, because its transcript is written later', async () => {
  const { read, reads } = reader({
    run: { completedAt: 900, events: [said('Để mình chạy thử.'), { kind: 'tool_use' }, said('Đã sửa xong.'), { kind: 'complete' }] },
    pages: [[said('Câu của lượt trước.')]],
  });
  assert.equal(await read('s1'), 'Đã sửa xong.');
  assert.equal(reads.count, 0);
});

test('what a helper agent said is not the reply', async () => {
  const { read } = reader({
    run: { completedAt: 900, events: [said('Đã sửa xong.'), { ...said('Kết quả tìm kiếm.'), parentToolUseId: 't1' }] },
  });
  assert.equal(await read('s1'), 'Đã sửa xong.');
});

test('a run that ended a while ago, or said nothing, is read from the transcript', async () => {
  const old = reader({ run: { completedAt: 1000, events: [said('Cũ.')] }, now: 60_000, pages: [[asked('Làm tiếp'), said('Mới.')]] });
  assert.equal(await old.read('s1'), 'Mới.');
  const silent = reader({ run: { completedAt: 900, events: [{ kind: 'complete' }] }, pages: [[asked('Làm'), said('Xong.')]] });
  assert.equal(await silent.read('s1'), 'Xong.');
});

test('waits for a transcript that is empty or still ends with the question', async () => {
  const { read, reads } = reader({
    pages: [[], [said('Câu của lượt trước.'), asked('Làm tiếp')], [said('Câu của lượt trước.'), asked('Làm tiếp'), said('Mới.')]],
  });
  assert.equal(await read('s1'), 'Mới.');
  assert.equal(reads.count, 3);
});

test('gives up rather than report the reply of an earlier turn', async () => {
  const { read, reads } = reader({ pages: [[said('Câu của lượt trước.'), asked('Làm tiếp')]] });
  assert.equal(await read('s1'), null);
  assert.ok(reads.count > 1 && reads.count < 20);
});
