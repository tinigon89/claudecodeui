import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createAssistantTools, type AssistantToolActions } from '@/modules/assistant/services/assistant-tools.service.js';
import { moveToRecycleBin } from '@/modules/assistant/services/assistant-trash.service.js';

/** The tools as Claude calls them, over a real MCP connection. */
async function withTools(
  overrides: Partial<AssistantToolActions>,
  runTest: (call: (name: string, input?: object) => Promise<{ text: string; isError: boolean }>, names: string[]) => Promise<void>,
): Promise<void> {
  const server = createAssistantTools({
    readBoard: () => ({ waiting: [], running: [], finished: [], failed: [] }),
    listProjects: () => [{ name: 'MC3D', path: '/p' }],
    listSessions: () => [],
    readSession: async () => null,
    sendToSession: async () => ({ sessionId: 's1' }),
    trashFiles: null,
    ...overrides,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await server.instance.connect(serverSide);
  await client.connect(clientSide);
  try {
    await runTest(async (name, input = {}) => {
      const result = await client.callTool({ name, arguments: input as Record<string, unknown> });
      return { text: (result.content as Array<{ text: string }>)[0].text, isError: result.isError === true };
    }, (await client.listTools()).tools.map((entry) => entry.name));
  } finally {
    await client.close();
  }
}

test('a session is read as a conversation, and a long one keeps its end', async () => {
  await withTools({
    readSession: async (id) => (id === 's1' ? [{ role: 'user', text: 'a'.repeat(20_000) }, { role: 'assistant', text: 'Xong.' }] : null),
  }, async (call) => {
    const { text } = await call('read_session', { sessionId: 's1' });
    assert.ok(text.length <= 12_000 && text.endsWith('Claude: Xong.'));
    assert.deepEqual(await call('read_session', { sessionId: 'x' }), { text: 'Không có phiên này.', isError: true });
  });
});

test('work goes to one place, and a refusal is told', async () => {
  const sent: unknown[] = [];
  await withTools({
    sendToSession: async (target, message) => {
      sent.push([target.sessionId ?? target.projectPath, message]);
      return target.sessionId === 'busy' ? { error: 'Đang bận.' } : { sessionId: 'new' };
    },
  }, async (call) => {
    assert.equal((await call('send_to_session', { message: 'x' })).isError, true);
    assert.equal((await call('send_to_session', { sessionId: 's', projectPath: '/p', message: 'x' })).isError, true);
    assert.deepEqual(sent, []);
    assert.match((await call('send_to_session', { projectPath: '/p', message: 'x' })).text, /new/);
    assert.deepEqual(await call('send_to_session', { sessionId: 'busy', message: 'x' }), { text: 'Đang bận.', isError: true });
  });
});

test('the recycle bin is offered only where there is one, takes full paths and names what stayed', async () => {
  await withTools({}, async (_call, names) => { assert.ok(!names.includes('trash_files')); });
  await withTools({
    trashFiles: async (paths) => paths.map((entry) => ({ path: entry, error: entry.endsWith('b') ? 'Too large.' : null })),
  }, async (call) => {
    assert.equal((await call('trash_files', { paths: ['a'] })).isError, true);
    const { text, isError } = await call('trash_files', { paths: [path.resolve('/a'), path.resolve('/b')] });
    assert.equal(isError, true);
    assert.match(text, /1\/2[\s\S]*Too large/);
  });
});

// Only a path that does not exist: a test must never put a real file in the user's recycle bin.
test('a path reaches Windows unchanged, and a missing one is reported', { skip: process.platform !== 'win32' }, async () => {
  const missing = path.join(os.tmpdir(), "không có 'x' $(1) [a].txt");
  assert.deepEqual(await moveToRecycleBin([missing]), [{ path: missing, error: 'Not found.' }]);
});
