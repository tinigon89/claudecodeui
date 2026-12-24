import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WebSocket } from 'ws';

import { createAssistantModule } from '@/modules/assistant/index.js';
import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { chatRunRegistry, type ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import type { AssistantFrame, AssistantState } from '@/shared/types.js';

/** The real module over a private database and an empty Claude session registry. */
async function withModule(runTest: (world: {
  state: () => AssistantState;
  waitFor: (condition: () => boolean) => Promise<void>;
  approvals: Map<string, unknown[]>;
  resolved: Array<[string, unknown]>;
  say: (message: object) => void;
}) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'assistant-module-'));
  await mkdir(path.join(directory, '.claude', 'sessions'), { recursive: true });
  const realHomedir = os.homedir;
  (os as unknown as { homedir: () => string }).homedir = () => directory;
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();

  const projectPath = path.join(realHomedir(), 'assistant-module-project');
  sessionsDb.createAppSession('s1', 'claude', projectPath, 'Sửa header');
  sessionsDb.createAppSession('temp', 'claude', path.join(os.tmpdir(), 'scratch'), 'Nháp');

  const approvals = new Map<string, unknown[]>();
  const resolved: Array<[string, unknown]> = [];
  const assistant = createAssistantModule({
    runtime: {
      getPendingApprovalsForSession: (sessionId: string) => approvals.get(sessionId) ?? [],
      resolveToolApproval: (requestId: string, decision: unknown) => { resolved.push([requestId, decision]); },
    } as unknown as ProviderRuntimeGateway,
  });
  const states: AssistantState[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send: (data: string) => {
      const frame = JSON.parse(data) as AssistantFrame;
      if (frame.type === 'state') states.push(frame.state);
    },
  });

  try {
    assistant.start();
    assistant.handleConnection(socket as never);
    const say = (message: object) => { socket.emit('message', Buffer.from(JSON.stringify(message))); };
    say({ type: 'presence', deviceId: 'd1', deviceName: 'Máy tính', visible: true, focused: true, attentive: true, viewingSessionId: null, audioReady: true });
    await runTest({
      state: () => states[states.length - 1],
      waitFor: async (condition) => {
        for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 25); });
        }
        assert.ok(condition(), 'condition never became true');
      },
      approvals, resolved, say,
    });
  } finally {
    assistant.stop();
    chatRunRegistry.clearAll();
    closeConnection();
    (os as unknown as { homedir: () => string }).homedir = realHomedir;
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(directory, { recursive: true, force: true });
  }
}

const startRun = (appSessionId: string) =>
  chatRunRegistry.startRun({ appSessionId, provider: 'claude', providerSessionId: null, connection: null, userId: null });

test('a chat run that completes reaches a connected tab, and one in the temp folder does not', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor }) => {
    assert.equal(state().devices[0].selected, true);
    startRun('temp');
    chatRunRegistry.completeRun('temp', { exitCode: 0 });
    startRun('s1');
    chatRunRegistry.completeRun('s1', { exitCode: 1 });
    await waitFor(() => state().board.failed.length > 0);
    const [item] = state().board.failed;
    assert.deepEqual([item.projectName, item.sessionName, item.summary], ['assistant-module-project', 'Sửa header', null]);
    assert.deepEqual(state().board.finished, []);
  });
});

test('a run stopped by the user stays off the board', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor }) => {
    startRun('s1');
    await waitFor(() => state().board.running.length === 1);
    chatRunRegistry.completeRun('s1', { exitCode: 0, aborted: true });
    await waitFor(() => state().board.running.length === 0);
    assert.deepEqual([state().board.finished, state().board.failed], [[], []]);
  });
});

test('an approval is answered from the board through the provider runtime', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor, approvals, resolved, say }) => {
    startRun('s1');
    approvals.set('s1', [{ requestId: 'r1', toolName: 'Bash', input: { command: 'npm test' }, receivedAt: new Date(5) }]);
    await waitFor(() => state().board.waiting.length === 1);
    assert.deepEqual([state().board.waiting[0].detail, state().board.waiting[0].receivedAt], ['npm test', 5]);
    say({ type: 'resolve-approval', requestId: 'r1', allow: true });
    assert.deepEqual(resolved, [['r1', { allow: true }]]);
  });
});
