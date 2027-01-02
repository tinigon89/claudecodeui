import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WebSocket } from 'ws';

import { createAssistantModule } from '@/modules/assistant/index.js';
import { assistantAgendaDb, closeConnection, getConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { chatRunRegistry, type ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import type { AssistantFrame, AssistantState } from '@/shared/types.js';

/** The real module over a private database and an empty Claude session registry. */
async function withModule(runTest: (world: {
  state: () => AssistantState;
  waitFor: (condition: () => boolean) => Promise<void>;
  approvals: Map<string, unknown[]>;
  resolved: Array<[string, unknown]>;
  say: (message: object) => void;
  spoken: string[];
  /** Closes the tab's connection, or opens it again. */
  disconnect: () => void;
  connect: () => void;
  assistant: ReturnType<typeof createAssistantModule>;
}) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  // Set when the tests run from a chat of a CloudCLI that has it, and then it names the owner's real folder.
  const previousWorkspace = process.env.ASSISTANT_WORKSPACE;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'assistant-module-'));
  await mkdir(path.join(directory, '.claude', 'sessions'), { recursive: true });
  const realHomedir = os.homedir;
  (os as unknown as { homedir: () => string }).homedir = () => directory;
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  process.env.ASSISTANT_WORKSPACE = path.join(directory, 'workspace');
  await initializeDatabase();
  // Flectar Mail as Claude knows it, played by a small program.
  await writeFile(path.join(directory, '.claude.json'), JSON.stringify({ mcpServers: { 'flectar-mail': { type: 'stdio', command: process.execPath, args: ['-e', `
    require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method } = JSON.parse(line);
      const events = [{ id: 1, title: 'Họp nhóm', start: '2027-01-02T15:00:00+07:00', all_day: false }];
      if (id) console.log(JSON.stringify({ id, result: method === 'initialize' ? {} : { structuredContent: { events } } }));
    });
  `] } } }));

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
  const spoken: string[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send: (data: string) => {
      const frame = JSON.parse(data) as AssistantFrame;
      if (frame.type === 'state') states.push(frame.state);
      else spoken.push(frame.text);
    },
  });

  try {
    assistant.start();
    const say = (message: object) => { socket.emit('message', Buffer.from(JSON.stringify(message))); };
    const connect = () => {
      assistant.handleConnection(socket as never);
      say({ type: 'presence', deviceId: 'd1', deviceName: 'Máy tính', visible: true, focused: true, attentive: true, viewingSessionId: null, audioReady: true });
    };
    connect();
    await runTest({
      connect,
      disconnect: () => { socket.emit('close'); socket.removeAllListeners(); },
      state: () => states[states.length - 1],
      waitFor: async (condition) => {
        for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 25); });
        }
        assert.ok(condition(), 'condition never became true');
      },
      approvals, resolved, say, spoken, assistant,
    });
  } finally {
    assistant.stop();
    chatRunRegistry.clearAll();
    closeConnection();
    (os as unknown as { homedir: () => string }).homedir = realHomedir;
    if (previousWorkspace === undefined) delete process.env.ASSISTANT_WORKSPACE;
    else process.env.ASSISTANT_WORKSPACE = previousWorkspace;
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

/** Puts a fork's row in place the way forking does. */
const addFork = (id: string, source: string, projectPath: string) => {
  sessionsDb.createAppSession(id, 'claude', projectPath, 'Nhánh');
  getConnection().prepare('UPDATE sessions SET forked_from_session_id = ? WHERE session_id = ?').run(source, id);
};

test('the conversation and every fork of it run under the gate, other sessions do not', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor, say, assistant }) => {
    assert.equal(assistant.findRun({ sessionId: 's1' }), null);
    say({ type: 'open-chat' });
    await waitFor(() => state().chats.length > 0);
    const { sessionId, projectPath } = state().chats[0];
    const run = assistant.findRun({ sessionId });
    assert.equal(run?.checkTool('Bash', { command: 'git push' }).decision, 'ask');
    assert.throws(() => assistant.findRun({ sessionId, memberRestricted: true }), /owner/);

    addFork('f1', sessionId, projectPath);
    addFork('f2', 'f1', projectPath);
    addFork('other', 's1', path.join(os.homedir(), 'x'));
    assert.ok(assistant.isOwn('f1') && assistant.isOwn('f2') && !assistant.isOwn('other'));
    getConnection().prepare('DELETE FROM sessions WHERE session_id = ?').run('f1');
    assert.ok(assistant.isOwn('f2'), 'deleting the fork between them does not free it');
  });
});

test('a new conversation goes on in the mode chosen for the last one', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor, say }) => {
    say({ type: 'open-chat' });
    await waitFor(() => state().chats.length > 0);
    const { sessionId } = state().chats[0];
    assert.ok(!sessionsDb.getSessionById(sessionId)?.permission_mode, 'nothing is chosen for the user');
    sessionsDb.setSessionPermissionMode(sessionId, 'auto');
    say({ type: 'new-chat', sessionId });
    await waitFor(() => state().chats[0].sessionId !== sessionId);
    assert.equal(sessionsDb.getSessionById(state().chats[0].sessionId)?.permission_mode, 'auto');
  });
});

test('a real link into another folder is followed before a file is read', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor, say, assistant }) => {
    say({ type: 'open-chat' });
    await waitFor(() => state().chats.length > 0);
    const { sessionId, projectPath } = state().chats[0];
    await mkdir(path.join(projectPath, '.hidden'), { recursive: true });
    await symlink(path.join(projectPath, '.hidden'), path.join(projectPath, 'open'), 'junction');
    const { checkTool } = assistant.findRun({ sessionId })!;
    assert.equal(checkTool('Read', { file_path: path.join(projectPath, 'open', 'a.txt') }).decision, 'ask');
    assert.equal(checkTool('Read', { file_path: path.join(projectPath, 'a.txt') }).decision, 'allow');
  });
});

test('a reminder that came due while nothing ran is reported and read out at the start', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor, say, spoken, assistant, connect, disconnect }) => {
    assistant.stop();
    say({ type: 'set-reminder', text: 'gọi khách', dueAt: Date.now() - 1000, repeat: null });
    say({ type: 'save-note', text: 'wifi', isPinned: true });
    disconnect();
    assistant.start();
    // Nobody could hear it yet.
    assert.equal(assistantAgendaDb.listReminders()[0].ringingFor, null);
    connect();
    await waitFor(() => spoken.length > 0);
    assert.deepEqual(spoken, ['Nhắc bạn: gọi khách']);
    await waitFor(() => state().agenda.reminders[0]?.ringingFor != null && state().agenda.notes.length === 1);
    say({ type: 'finish-reminder', id: state().agenda.reminders[0].id });
    await waitFor(() => state().agenda.reminders.length === 0);
  });
});

test('the appointments of the connected calendar reach the page', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor }) => {
    await waitFor(() => state().agenda.events !== null);
    assert.deepEqual(state().agenda.events?.map(({ title, startAt }) => [title, startAt]), [['Họp nhóm', Date.parse('2027-01-02T08:00:00Z')]]);
  });
});

test('every turn is told what time it is', { concurrency: false }, async () => {
  await withModule(async ({ state, waitFor, say, assistant }) => {
    say({ type: 'open-chat' });
    await waitFor(() => state().chats.length > 0);
    const year = new Date().getFullYear();
    const { sessionId } = state().chats[0];
    assert.match(assistant.findRun({ sessionId })!.turnNote!, new RegExp(`^Bây giờ là .* ${year}-\\d\\d-\\d\\d \\d\\d:\\d\\d\\.$`));
    say({ type: 'start-call', sessionId });
    assert.match(assistant.findRun({ sessionId })!.turnNote!, /^Bây giờ là [^\n]*\n.*đang gọi thoại/);
  });
});
