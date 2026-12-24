import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { listBusyClaudeCliSessions, readClaudeCliSessionStatus } from '@/modules/providers/services/claude-cli-liveness.service.js';

/** Points the CLI's session registry at a temp home holding the given files. */
async function withRegistry(files: Record<string, unknown>, runTest: () => Promise<void>): Promise<void> {
  const homeDirectory = await mkdtemp(path.join(os.tmpdir(), 'claude-liveness-'));
  const registry = path.join(homeDirectory, '.claude', 'sessions');
  await mkdir(registry, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(registry, name), typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
  }

  const realHomedir = os.homedir;
  (os as unknown as { homedir: () => string }).homedir = () => homeDirectory;
  try {
    await runTest();
  } finally {
    (os as unknown as { homedir: () => string }).homedir = realHomedir;
    await rm(homeDirectory, { recursive: true, force: true });
  }
}

// Far above any pid Windows or Linux hands out, so never a live process.
const DEAD_PID = 2 ** 30;

test('a live session reports the status the CLI recorded', { concurrency: false }, async () => {
  await withRegistry({
    '1.json': { sessionId: 'busy-one', pid: process.pid, status: 'busy' },
    '2.json': { sessionId: 'idle-one', pid: process.pid, status: 'idle' },
    '3.json': { sessionId: 'asking-one', pid: process.pid, status: 'waiting' },
    'broken.json': '{"pid":',
  }, async () => {
    assert.equal(await readClaudeCliSessionStatus('busy-one'), 'busy');
    assert.equal(await readClaudeCliSessionStatus('idle-one'), 'idle');
    assert.equal(await readClaudeCliSessionStatus('asking-one'), 'other');
  });
});

test('no record, or one whose process is dead, is gone', { concurrency: false }, async () => {
  await withRegistry({ '1.json': { sessionId: 'crashed', pid: DEAD_PID, status: 'busy' } }, async () => {
    assert.equal(await readClaudeCliSessionStatus('crashed'), 'gone');
    assert.equal(await readClaudeCliSessionStatus('unknown'), 'gone');
  });
});

test('a session open in two processes counts as working while either is', { concurrency: false }, async () => {
  await withRegistry({
    '1.json': { sessionId: 'twice', pid: process.pid, status: 'idle' },
    '2.json': { sessionId: 'twice', pid: process.pid, status: 'busy' },
  }, async () => {
    assert.equal(await readClaudeCliSessionStatus('twice'), 'busy');
  });
});

test('without a registry every session is gone', { concurrency: false }, async () => {
  await withRegistry({}, async () => {
    await rm(path.join(os.homedir(), '.claude', 'sessions'), { recursive: true });
    assert.equal(await readClaudeCliSessionStatus('any'), 'gone');
    assert.deepEqual(await listBusyClaudeCliSessions(), []);
  });
});

test('an unreadable registry is an error for one session, and an empty list for the poll', { concurrency: false }, async () => {
  await withRegistry({}, async () => {
    const registry = path.join(os.homedir(), '.claude', 'sessions');
    await rm(registry, { recursive: true });
    await writeFile(registry, 'not a directory', 'utf8');
    await assert.rejects(readClaudeCliSessionStatus('any'));
    assert.deepEqual(await listBusyClaudeCliSessions(), []);
  });
});

test('a busy session counts from when it became busy, not from when its terminal opened', { concurrency: false }, async () => {
  await withRegistry({
    '1.json': { sessionId: 'new-cli', pid: process.pid, status: 'busy', startedAt: 1_000, statusUpdatedAt: 9_000 },
    '2.json': { sessionId: 'old-cli', pid: process.pid, status: 'busy', startedAt: 2_000 },
  }, async () => {
    const busy = await listBusyClaudeCliSessions();
    assert.deepEqual(busy.map((entry) => [entry.providerSessionId, entry.startedAt]).sort(), [['new-cli', 9_000], ['old-cli', 2_000]]);
  });
});
