import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readClaudeCliSessionStatus } from '@/modules/providers/services/claude-cli-liveness.service.js';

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
