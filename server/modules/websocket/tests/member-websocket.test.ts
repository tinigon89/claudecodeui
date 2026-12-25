import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WebSocket } from 'ws';

import {
  closeConnection,
  initializeDatabase,
  projectMembersDb,
  projectsDb,
  sessionsDb,
  userDb,
} from '@/modules/database/index.js';
import { sideQuestionsService } from '@/modules/providers/index.js';
import { handleChatConnection, runDetachedChatTurn } from '@/modules/websocket/services/chat-websocket.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import {
  broadcastSessionUpserted,
  broadcastSessionUpsertedBatch,
} from '@/modules/websocket/services/session-upsert-broadcast.service.js';
import { createWebSocketServer } from '@/modules/websocket/services/websocket-server.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * A member reaches only the projects shared with them. Project A is shared,
 * project B is not; `A_CODEX` is a shared-project session on a provider
 * members may not run.
 */
const A_SESSION = 'a-claude';
const A_CODEX = 'a-codex';
const B_SESSION = 'b-claude';

type FakeSocket = EventEmitter & {
  readyState: number;
  OPEN: number;
  frames: Array<Record<string, unknown>>;
  send: (data: string) => void;
  close: () => void;
};

function createFakeSocket(): FakeSocket {
  const socket = new EventEmitter() as FakeSocket;
  socket.readyState = 1;
  socket.OPEN = 1;
  socket.frames = [];
  socket.send = (data: string) => {
    const frame = JSON.parse(data) as Record<string, unknown>;
    socket.frames.push(frame);
    socket.emit('test:frame', frame);
  };
  socket.close = () => {};
  return socket;
}

/** Resolves on the first frame `matches` accepts, or rejects after `timeoutMs`. */
function waitForFrame(
  socket: FakeSocket,
  matches: (frame: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const existing = socket.frames.find(matches);
  if (existing) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve, reject) => {
    const onFrame = (frame: Record<string, unknown>) => {
      if (matches(frame)) {
        clearTimeout(timer);
        socket.off('test:frame', onFrame);
        resolve(frame);
      }
    };
    const timer = setTimeout(() => {
      socket.off('test:frame', onFrame);
      reject(new Error(`No matching frame within ${timeoutMs} ms`));
    }, timeoutMs);
    socket.on('test:frame', onFrame);
  });
}

type RunCall = { provider: string; options: Record<string, unknown> };

function createRuntime(runs: RunCall[]) {
  return {
    hasRuntime: () => true,
    run: async (provider: string, _command: string, options: Record<string, unknown>) => {
      runs.push({ provider, options });
    },
    abort: async () => true,
    stopBackgroundTask: async () => true,
    hasBackgroundWork: () => false,
    getPendingApprovalsForSession: () => [],
    resolveToolApproval: () => {},
  } as never;
}

type Fixture = {
  adminId: number;
  memberId: number;
  pathA: string;
  pathB: string;
  /** A folder that exists, for an admin's hand-picked cwd. */
  elsewhere: string;
};

async function withFixture(runTest: (fixture: Fixture) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'member-websocket-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    const folderA = path.join(tempDirectory, 'project-a');
    const folderB = path.join(tempDirectory, 'project-b');
    const elsewhere = path.join(tempDirectory, 'elsewhere');
    await Promise.all([mkdir(folderA), mkdir(folderB), mkdir(elsewhere)]);

    const adminId = Number(userDb.createUser('owner', 'not-a-real-hash').id);
    const memberId = Number(userDb.createUser('guest', 'not-a-real-hash', 'member').id);
    const projectA = projectsDb.createProjectPath(folderA).project!;
    const projectB = projectsDb.createProjectPath(folderB).project!;
    projectMembersDb.setProjectIds(memberId, [projectA.project_id]);

    sessionsDb.createAppSession(A_SESSION, 'claude', projectA.project_path, 'A chat');
    sessionsDb.createAppSession(A_CODEX, 'codex', projectA.project_path, 'A codex chat');
    sessionsDb.createAppSession(B_SESSION, 'claude', projectB.project_path, 'B chat');

    await runTest({ adminId, memberId, pathA: projectA.project_path, pathB: projectB.project_path, elsewhere });
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

function connect(user: Record<string, unknown>, runs: RunCall[] = []): FakeSocket {
  const socket = createFakeSocket();
  handleChatConnection(socket as never, { user } as never, { runtime: createRuntime(runs) });
  return socket;
}

const memberUser = (fixture: Fixture) => ({ userId: fixture.memberId, username: 'guest', role: 'member' });
const adminUser = (fixture: Fixture) => ({ userId: fixture.adminId, username: 'owner', role: 'admin' });

/** Options a member could craft by hand to escape the project folder or the approvals. */
const craftedOptions = (cwd: string) => ({
  cwd,
  projectPath: cwd,
  permissionMode: 'bypassPermissions',
  toolsSettings: { allowedTools: ['Bash(*)'], disallowedTools: [], skipPermissions: true },
  skipPermissions: true,
  model: 'sonnet',
});

test('a member run ignores a crafted cwd, permission mode and tools settings', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const socket = connect(memberUser(fixture), runs);
    socket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: A_SESSION,
      content: 'hello',
      options: craftedOptions('C:/'),
    }));
    await waitForFrame(socket, (frame) => frame.kind === 'complete');

    assert.equal(runs.length, 1);
    const options = runs[0].options;
    assert.equal(options.cwd, fixture.pathA);
    assert.equal(options.projectPath, fixture.pathA);
    assert.equal(options.permissionMode, 'acceptEdits');
    assert.equal('toolsSettings' in options, false);
    assert.equal('skipPermissions' in options, false);
    assert.equal(options.memberRestricted, true);
    // Everything else the composer chose still goes through.
    assert.equal(options.model, 'sonnet');
    assert.equal(options.sessionId, A_SESSION);
    // The session remembers the mode it really ran with, not the crafted one.
    assert.equal(sessionsDb.getSessionById(A_SESSION)?.permission_mode, 'acceptEdits');
  });
});

test("an admin's run options pass through untouched", async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const socket = connect(adminUser(fixture), runs);
    const options = craftedOptions(fixture.elsewhere);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: B_SESSION, content: 'hello', options }));
    await waitForFrame(socket, (frame) => frame.kind === 'complete');

    assert.equal(runs.length, 1);
    const received = runs[0].options;
    assert.equal(received.cwd, fixture.elsewhere);
    // projectPath always comes from the session row for everyone.
    assert.equal(received.projectPath, fixture.pathB);
    assert.equal(received.permissionMode, 'bypassPermissions');
    assert.deepEqual(received.toolsSettings, options.toolsSettings);
    assert.equal(received.skipPermissions, true);
    assert.equal('memberRestricted' in received, false);
  });
});

test('a member cannot send, edit, steer, abort or stop tasks in an unshared session', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const socket = connect(memberUser(fixture), runs);
    const frames = [
      { type: 'chat.send', sessionId: B_SESSION, content: 'hello' },
      { type: 'chat.edit-send', sessionId: B_SESSION, content: 'hello', anchorId: 'x' },
      { type: 'chat.steer', sessionId: B_SESSION, content: 'hello' },
      { type: 'chat.side_question', sessionId: B_SESSION, sideQuestionId: 'q1', question: 'why?' },
      { type: 'chat.abort', sessionId: B_SESSION },
      { type: 'chat.stop-task', sessionId: B_SESSION, taskId: 't1' },
    ];
    for (const frame of frames) {
      socket.frames.length = 0;
      socket.emit('message', JSON.stringify(frame));
      const refusal = await waitForFrame(socket, (candidate) => candidate.kind === 'protocol_error');
      assert.equal(refusal.code, 'MEMBER_FORBIDDEN', `${frame.type} must be refused`);
      assert.equal(refusal.sessionId, B_SESSION);
    }
    assert.equal(runs.length, 0);
    assert.equal(chatRunRegistry.isProcessing(B_SESSION), false);
  });
});

test('a member subscribing to an unshared session gets MEMBER_FORBIDDEN, not its stream', async () => {
  await withFixture(async (fixture) => {
    const socket = connect(memberUser(fixture));
    socket.emit('message', JSON.stringify({
      type: 'chat.subscribe',
      sessions: [{ sessionId: B_SESSION }, { sessionId: A_SESSION }],
    }));
    await waitForFrame(socket, (frame) => frame.kind === 'chat_subscribed' && frame.sessionId === A_SESSION);

    const refusal = socket.frames.find((frame) => frame.kind === 'protocol_error');
    assert.equal(refusal?.code, 'MEMBER_FORBIDDEN');
    assert.equal(refusal?.sessionId, B_SESSION);
    assert.equal(
      socket.frames.some((frame) => frame.kind === 'chat_subscribed' && frame.sessionId === B_SESSION),
      false,
    );
  });
});

test('an open socket of a member locked afterwards can no longer run turns', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const socket = connect(memberUser(fixture), runs);
    userDb.setMemberActive(fixture.memberId, false);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: A_SESSION, content: 'hello' }));
    const refusal = await waitForFrame(socket, (frame) => frame.kind === 'protocol_error');
    assert.equal(refusal.code, 'MEMBER_FORBIDDEN');
    assert.equal(runs.length, 0);
  });
});

test('a member cannot run a session of another provider, even in a shared project', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const socket = connect(memberUser(fixture), runs);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: A_CODEX, content: 'hello' }));
    const refusal = await waitForFrame(socket, (frame) => frame.kind === 'protocol_error');
    assert.equal(refusal.code, 'MEMBER_FORBIDDEN');
    assert.equal(runs.length, 0);
  });
});

test('a queued or scheduled turn of a member is refused in an unshared session', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const result = await runDetachedChatTurn(
      { sessionId: B_SESSION, userId: fixture.memberId, content: 'nightly' },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, false);
    assert.ok(result.error);
    assert.equal(runs.length, 0);
    assert.equal(chatRunRegistry.isProcessing(B_SESSION), false);
  });
});

test('a queued or scheduled turn of a member is refused on another provider', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const result = await runDetachedChatTurn(
      { sessionId: A_CODEX, userId: fixture.memberId, content: 'nightly' },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, false);
    assert.ok(result.error);
    assert.equal(runs.length, 0);
  });
});

test('a queued turn of a locked member does not run', async () => {
  await withFixture(async (fixture) => {
    userDb.setMemberActive(fixture.memberId, false);
    const runs: RunCall[] = [];
    const result = await runDetachedChatTurn(
      { sessionId: A_SESSION, userId: fixture.memberId, content: 'nightly' },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, false);
    assert.ok(result.error);
    assert.equal(runs.length, 0);
  });
});

test('a queued or scheduled turn of a member runs with the member options', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const result = await runDetachedChatTurn(
      { sessionId: A_SESSION, userId: fixture.memberId, content: 'nightly', options: craftedOptions('C:/') },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, true);
    assert.equal(runs.length, 1);
    const options = runs[0].options;
    assert.equal(options.cwd, fixture.pathA);
    assert.equal(options.projectPath, fixture.pathA);
    assert.equal(options.permissionMode, 'acceptEdits');
    assert.equal('toolsSettings' in options, false);
    assert.equal('skipPermissions' in options, false);
    assert.equal(options.memberRestricted, true);
  });
});

// Only a sender the database knows runs with the owner's rights: an id that
// names no active user (a removed account, a typo in a stored row) is refused.
test('a queued or scheduled turn from an id that matches no active user does not run', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const unknownId = fixture.adminId + fixture.memberId + 1000;
    const result = await runDetachedChatTurn(
      { sessionId: A_SESSION, userId: unknownId, content: 'nightly', options: craftedOptions(fixture.elsewhere) },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, false);
    assert.match(result.error ?? '', /account/i);
    assert.equal(runs.length, 0);
    assert.equal(chatRunRegistry.isProcessing(A_SESSION), false);

    const textId = await runDetachedChatTurn(
      { sessionId: A_SESSION, userId: 'not-a-number', content: 'nightly' },
      { runtime: createRuntime(runs) },
    );
    assert.equal(textId.started, false);
    assert.equal(runs.length, 0);
  });
});

// A turn without a sender (no caller stores one today) is the system's own and
// keeps running as before.
test('a detached turn without a sender still runs unrestricted', async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const result = await runDetachedChatTurn(
      { sessionId: A_SESSION, userId: null, content: 'nightly', options: craftedOptions(fixture.elsewhere) },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, true);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].options.cwd, fixture.elsewhere);
    assert.equal('memberRestricted' in runs[0].options, false);
  });
});

test("an admin's queued turn keeps its options", async () => {
  await withFixture(async (fixture) => {
    const runs: RunCall[] = [];
    const options = craftedOptions(fixture.elsewhere);
    const result = await runDetachedChatTurn(
      { sessionId: B_SESSION, userId: fixture.adminId, content: 'nightly', options },
      { runtime: createRuntime(runs) },
    );
    assert.equal(result.started, true);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].options.cwd, fixture.elsewhere);
    assert.equal(runs[0].options.permissionMode, 'bypassPermissions');
    assert.deepEqual(runs[0].options.toolsSettings, options.toolsSettings);
    assert.equal('memberRestricted' in runs[0].options, false);
  });
});

test('session upserts reach a member only for shared projects', async () => {
  await withFixture(async (fixture) => {
    const member = connect(memberUser(fixture));
    const admin = connect(adminUser(fixture));

    await broadcastSessionUpserted(B_SESSION);
    assert.equal(admin.frames.filter((frame) => frame.kind === 'session_upserted').length, 1);
    assert.equal(member.frames.filter((frame) => frame.kind === 'session_upserted').length, 0);

    await broadcastSessionUpserted(A_SESSION);
    assert.equal(member.frames.filter((frame) => frame.kind === 'session_upserted').length, 1);

    admin.frames.length = 0;
    member.frames.length = 0;
    await broadcastSessionUpsertedBatch([B_SESSION, A_SESSION]);
    assert.deepEqual(
      admin.frames.map((frame) => frame.sessionId).sort(),
      [A_SESSION, B_SESSION],
    );
    assert.deepEqual(member.frames.map((frame) => frame.sessionId), [A_SESSION]);
  });
});

/** Opens a real socket to `pathname` and resolves with how it closed, or 'open' if it stayed open. */
async function connectOverNetwork(
  role: 'admin' | 'member',
  pathname: string,
): Promise<{ code: number | 'open'; reason: string; assistantCalls: number }> {
  const server = http.createServer();
  let assistantCalls = 0;
  const wss = createWebSocketServer(server, {
    verifyClient: {
      isPlatform: false,
      authenticateWebSocket: () => ({ userId: role === 'admin' ? 1 : 2, username: role, role }),
    },
    chat: { runtime: createRuntime([]) },
    shell: {} as never,
    getPluginPort: () => null,
    assistant: {
      handleConnection: () => {
        assistantCalls += 1;
      },
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const client = new WebSocket(`ws://127.0.0.1:${port}${pathname}?token=t`);
  try {
    return await new Promise((resolve, reject) => {
      client.once('close', (code, reason) => resolve({ code, reason: reason.toString(), assistantCalls }));
      client.once('error', reject);
      // Admin connections the handler keeps open never close on their own.
      client.once('open', () => setTimeout(() => resolve({ code: 'open', reason: '', assistantCalls }), 200));
    });
  } finally {
    client.terminate();
    for (const socket of wss.clients) {
      socket.terminate();
    }
    wss.close();
    server.close();
  }
}

test('a member connection to the shell, assistant or plugin sockets is closed with 4403', async () => {
  for (const pathname of ['/shell', '/assistant-ws', '/plugin-ws/some-plugin']) {
    const result = await connectOverNetwork('member', pathname);
    assert.equal(result.code, 4403, `${pathname} must be refused`);
    assert.equal(result.reason, 'member-forbidden');
    assert.equal(result.assistantCalls, 0);
  }
});

test('an admin still reaches the assistant socket', async () => {
  const result = await connectOverNetwork('admin', '/assistant-ws');
  assert.equal(result.code, 'open');
  assert.equal(result.assistantCalls, 1);
});

/** Starts a turn for `sender` that stays running, then has `steerer` steer into it. */
async function steerIntoRunningTurn(senderRole: 'admin' | 'member', steererRole: 'admin' | 'member') {
  let reply: Record<string, unknown> = {};
  const steered: string[] = [];
  await withFixture(async (fixture) => {
    let finishRun = () => {};
    const runtime = {
      ...(createRuntime([]) as object),
      run: () => new Promise<void>((resolve) => { finishRun = resolve; }),
      steer: async (_provider: string, _sessionId: string, content: string) => {
        steered.push(content);
        return true;
      },
    } as never;
    const open = (role: 'admin' | 'member') => {
      const socket = createFakeSocket();
      const user = role === 'admin' ? adminUser(fixture) : memberUser(fixture);
      handleChatConnection(socket as never, { user } as never, { runtime });
      return socket;
    };

    const sender = open(senderRole);
    sender.emit('message', JSON.stringify({ type: 'chat.send', sessionId: A_SESSION, content: 'work' }));
    const steerer = open(steererRole);
    steerer.emit('message', JSON.stringify({
      type: 'chat.steer', sessionId: A_SESSION, content: 'also this', messageId: 'm1',
    }));
    reply = await waitForFrame(steerer, (frame) => frame.kind === 'protocol_error' || frame.kind === 'chat_steer_accepted');
    finishRun();
    await waitForFrame(sender, (frame) => frame.kind === 'complete');
  });
  return { reply, steered };
}

test('a member cannot steer into a turn an admin started', async () => {
  const { reply, steered } = await steerIntoRunningTurn('admin', 'member');
  assert.equal(reply.kind, 'protocol_error');
  // The code the client answers by queueing the text as the next turn.
  assert.equal(reply.code, 'STEER_UNAVAILABLE');
  assert.equal(reply.sessionId, A_SESSION);
  assert.equal(typeof reply.messageId, 'string');
  assert.deepEqual(steered, []);
});

test('a member can steer into a turn a member started', async () => {
  const { reply, steered } = await steerIntoRunningTurn('member', 'member');
  assert.equal(reply.kind, 'chat_steer_accepted');
  assert.deepEqual(steered, ['also this']);
});

test('an admin can steer into any turn', async () => {
  for (const sender of ['admin', 'member'] as const) {
    const { reply, steered } = await steerIntoRunningTurn(sender, 'admin');
    assert.equal(reply.kind, 'chat_steer_accepted', `${sender} turn`);
    assert.deepEqual(steered, ['also this']);
  }
});

// A side question's events carry its question and answer text.
test('side question events reach a member only for shared projects', async () => {
  await withFixture(async (fixture) => {
    const member = connect(memberUser(fixture));
    const admin = connect(adminUser(fixture));
    const sideQuestions = sideQuestionsService;
    const runtime = {
      askSideQuestion: async () => ({ status: 'done' as const, answer: 'secret' }),
    };
    const ask = (sessionId: string, sideQuestionId: string) => sideQuestions.ask({
      sessionId,
      provider: 'claude',
      providerSessionId: null,
      projectPath: null,
      sideQuestionId,
      question: 'why?',
      model: null,
    }, runtime);
    const sessionsSeen = (socket: FakeSocket) => socket.frames
      .filter((frame) => frame.kind === 'side_question')
      .map((frame) => `${String(frame.sessionId)}:${String(frame.phase)}`);

    await ask(B_SESSION, 'qb');
    sideQuestions.dismiss(B_SESSION, 'qb');
    assert.deepEqual(sessionsSeen(member), []);
    assert.deepEqual(sessionsSeen(admin), [`${B_SESSION}:started`, `${B_SESSION}:done`, `${B_SESSION}:dismissed`]);

    await ask(A_SESSION, 'qa');
    assert.deepEqual(sessionsSeen(member), [`${A_SESSION}:started`, `${A_SESSION}:done`]);
    assert.equal(admin.frames.length, 5);
  });
});

/**
 * Answers one pending prompt as `role`, and reports what reached the runtime
 * and what the answering socket was told.
 */
async function answerPrompt(
  role: 'admin' | 'member',
  pending: { sessionId: string; memberRestricted: boolean } | null,
) {
  const resolved: string[] = [];
  let frames: Array<Record<string, unknown>> = [];
  await withFixture(async (fixture) => {
    const runtime = {
      ...(createRuntime([]) as object),
      describePendingApproval: () => pending,
      resolveToolApproval: (requestId: string) => { resolved.push(requestId); },
    } as never;
    const socket = createFakeSocket();
    const user = role === 'admin' ? adminUser(fixture) : memberUser(fixture);
    handleChatConnection(socket as never, { user } as never, { runtime });
    socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'r1', allow: true }));
    await new Promise((resolve) => { setTimeout(resolve, 25); });
    frames = socket.frames;
  });
  return { resolved, frames };
}

test("a member cannot answer the prompt of an admin's run", async () => {
  const { resolved, frames } = await answerPrompt('member', { sessionId: A_SESSION, memberRestricted: false });
  assert.deepEqual(resolved, [], 'the request stays pending for the admin');
  // A code of its own: the client does not idle the running turn on it.
  assert.equal(frames[0]?.code, 'PERMISSION_FORBIDDEN');
});

test('a member cannot answer a prompt of an unshared session, or one nothing is waiting on', async () => {
  for (const pending of [{ sessionId: B_SESSION, memberRestricted: true }, null]) {
    const { resolved } = await answerPrompt('member', pending);
    assert.deepEqual(resolved, [], JSON.stringify(pending));
  }
});

test("a member can answer the prompt of a member's run", async () => {
  const { resolved, frames } = await answerPrompt('member', { sessionId: A_SESSION, memberRestricted: true });
  assert.deepEqual(resolved, ['r1']);
  assert.deepEqual(frames, []);
});

test('an admin can answer any prompt', async () => {
  for (const pending of [{ sessionId: B_SESSION, memberRestricted: false }, { sessionId: A_SESSION, memberRestricted: true }, null]) {
    const { resolved } = await answerPrompt('admin', pending);
    assert.deepEqual(resolved, ['r1']);
  }
});

/**
 * A turn of `senderRole` that asks for one approval, watched by the member from
 * before the prompt (live) and from after it (subscribe: replay and pending
 * list), and by an admin.
 */
async function watchPrompt(senderRole: 'admin' | 'member') {
  const memberRestricted = senderRole === 'member';
  const seen = { live: [] as unknown[], replayed: [] as unknown[], pending: [] as unknown[], admin: [] as unknown[] };
  await withFixture(async (fixture) => {
    let writer: { send: (message: unknown) => void } | null = null;
    let finishRun = () => {};
    let waiting: Array<{ requestId: string }> = [];
    const runtime = {
      ...(createRuntime([]) as object),
      run: (_provider: string, _command: string, _options: unknown, runWriter: typeof writer) => {
        writer = runWriter;
        return new Promise<void>((resolve) => { finishRun = resolve; });
      },
      getPendingApprovalsForSession: () => waiting,
      describePendingApproval: () => ({ sessionId: A_SESSION, memberRestricted }),
    } as never;
    const open = (role: 'admin' | 'member') => {
      const socket = createFakeSocket();
      const user = role === 'admin' ? adminUser(fixture) : memberUser(fixture);
      handleChatConnection(socket as never, { user } as never, { runtime });
      return socket;
    };
    const subscribe = async (socket: FakeSocket) => {
      socket.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: A_SESSION }] }));
      return waitForFrame(socket, (frame) => frame.kind === 'chat_subscribed');
    };
    const prompts = (socket: FakeSocket) => socket.frames
      .filter((frame) => frame.kind === 'permission_request')
      .map((frame) => frame.requestId);

    const sender = open(senderRole);
    sender.emit('message', JSON.stringify({ type: 'chat.send', sessionId: A_SESSION, content: 'work' }));
    const liveMember = open('member');
    await subscribe(liveMember);
    const admin = open('admin');
    await subscribe(admin);

    waiting = [{ requestId: 'r1' }];
    writer!.send({
      kind: 'permission_request',
      provider: 'claude',
      requestId: 'r1',
      ...(memberRestricted ? { memberRestricted: true } : {}),
    });
    const lateMember = open('member');
    const ack = await subscribe(lateMember);

    seen.live = prompts(liveMember);
    seen.replayed = prompts(lateMember);
    seen.pending = (ack.pendingPermissions as Array<{ requestId: string }>).map((request) => request.requestId);
    seen.admin = prompts(admin);
    finishRun();
    await waitForFrame(sender, (frame) => frame.kind === 'complete');
  });
  return seen;
}

test("a member does not receive the prompt of an admin's run, live or on subscribe", async () => {
  assert.deepEqual(await watchPrompt('admin'), { live: [], replayed: [], pending: [], admin: ['r1'] });
});

test("a member receives the prompts of a member's run", async () => {
  assert.deepEqual(await watchPrompt('member'), { live: ['r1'], replayed: ['r1'], pending: ['r1'], admin: ['r1'] });
});
