import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readClaudeTurnEnding } from '@/modules/providers/services/claude-turn-ending.service.js';

const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const text = (value: string) => [{ type: 'text', text: value }];
const assistant = (stopReason: string | null, type: string, extra: object = {}) => (
  { type: 'assistant', message: { role: 'assistant', stop_reason: stopReason, content: [{ type, text: 'Xong.' }] }, ...extra }
);
const prompt = user('Sửa giúp tôi');
const toolCall = assistant('tool_use', 'tool_use');
const toolResult = user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]);
const reply = assistant('end_turn', 'text');

async function endingOf(entries: unknown[]): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'claude-ending-'));
  try {
    const file = path.join(directory, 'session.jsonl');
    await writeFile(file, entries.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n'), 'utf8');
    return await readClaudeTurnEnding(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('a turn that ends with a reply is replied', async () => {
  assert.equal(await endingOf([prompt, toolCall, toolResult, reply]), 'replied');
});

test('records that are not part of the conversation are passed over', async () => {
  assert.equal(await endingOf([
    prompt,
    reply,
    { type: 'system', subtype: 'turn_duration' },
    user('Caveat: local commands', { isMeta: true }),
    user('<command-name>/model</command-name>'),
    user('<local-command-stdout>Set model</local-command-stdout>'),
    user('Summary of the conversation', { isCompactSummary: true }),
    user('Subagent prompt', { isSidechain: true }),
    '{"type":"assis',
  ]), 'replied');
});

test('a turn without a reply is unfinished', async () => {
  assert.equal(await endingOf([prompt, reply, prompt]), 'unfinished');
  assert.equal(await endingOf([prompt, toolCall]), 'unfinished');
  assert.equal(await endingOf([prompt, toolCall, toolResult]), 'unfinished');
  assert.equal(await endingOf([]), 'unfinished');
});

test('a turn the user interrupted is interrupted', async () => {
  assert.equal(await endingOf([prompt, user(text('[Request interrupted by user]'))]), 'interrupted');
  assert.equal(await endingOf([prompt, toolCall, toolResult, user(text('[Request interrupted by user for tool use]'))]), 'interrupted');
});

test('a turn that ends with an API error is failed', async () => {
  assert.equal(await endingOf([prompt, assistant('stop_sequence', 'text', { isApiErrorMessage: true })]), 'failed');
});

test('a last record longer than one read is still found', async () => {
  assert.equal(await endingOf([prompt, toolCall, user([{ type: 'tool_result', content: 'x'.repeat(700_000) }])]), 'unfinished');
  assert.equal(await endingOf([prompt, reply, { type: 'system', content: 'x'.repeat(700_000) }]), 'replied');
});
