import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import type { MonitorPendingApproval } from '@/modules/assistant/services/assistant-monitor.service.js';
import { createAssistantService } from '@/modules/assistant/services/assistant.service.js';
import type { AssistantOutcome, AssistantPresence, AssistantState, AssistantVoice } from '@/shared/types.js';

type Frame = { type: 'state'; state: AssistantState } | { type: 'speak'; text: string; voice: string | null };
type Row = { sessionId: string; outcome: AssistantOutcome; summary: string | null; finishedAt: number; seen: boolean };

/** The service with a scripted monitor, summary, runtime and database around it. */
function createWorld(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rows: Row[] = [];
  const pending = new Map<string, MonitorPendingApproval[]>();
  const running: Array<{ sessionId: string; startedAt: number; background: boolean }> = [];
  const resolved: Array<{ requestId: string; allow: boolean }> = [];
  const summaries = new Map<string, (value: { summary: string; needsAttention: boolean } | null) => void>();
  const viewed = new Set<string>();
  const forgotten: string[] = [];
  let speakers: string[] = ['c1'];
  const voices = { listed: [] as AssistantVoice[], chosen: null as string | null };
  let clock = 100;
  let storeFails = false;
  const unseen = () => rows.filter((row) => !row.seen).map(({ seen: _seen, ...row }) => row);

  /** The user's own conversation is session `own`; `handed` was given out by the assistant. */
  const chatCalls: string[] = [];
  const CHAT = { number: 1, name: 'Trợ lý', isRunning: false, sessionId: 'own', projectId: 'p', projectPath: '/ws', projectName: 'ws' };

  const service = createAssistantService({
    chat: {
      list: () => (chatCalls.includes('open') ? [CHAT] : []),
      open: () => { chatCalls.push('open'); },
      startNew: (id) => { chatCalls.push(`new ${id}`); },
      add: () => { chatCalls.push('add'); },
      close: (id) => { chatCalls.push(`close ${id}`); },
      isConversation: (sessionId) => sessionId === 'own',
      reportsOn: (sessionId) => sessionId === 'handed',
      listenForReply: (id, chat) => { chatCalls.push(`listen ${id} ${chat}`); },
      startCall: (id, chat) => { chatCalls.push(`call ${id} ${chat}`); },
      endCall: (id) => { chatCalls.push(`hang up ${id}`); },
      disconnect: (id) => { chatCalls.push(`left ${id}`); },
    },
    gate: {
      listRemembered: () => (chatCalls.includes('forget r1') ? [] : [{ id: 'r1', label: 'Chạy npm test', createdAt: 1 }]),
      forget: (id) => { chatCalls.push(`forget ${id}`); },
      pause: () => { chatCalls.push('pause'); },
      resume: () => { chatCalls.push('resume'); },
      readPausedUntil: () => (chatCalls.at(-1) === 'pause' ? 99 : null),
    },
    agenda: {
      list: () => ({ reminders: [], notes: [{ id: 'n1', text: 'wifi', isPinned: true, updatedAt: 1 }] }),
      setReminder: ({ id, text }) => { chatCalls.push(`remind ${id} ${text}`); return { error: '' }; },
      finishReminder: (id) => { chatCalls.push(`done ${id}`); return { error: '' }; },
      snoozeReminder: (id, minutes) => { chatCalls.push(`snooze ${id} ${minutes}`); return { error: '' }; },
      saveNote: ({ id, text }) => { chatCalls.push(`note ${id} ${text}`); return { error: '' }; },
      remove: (id) => { chatCalls.push(`remove ${id}`); return { error: '' }; },
    },
    listEvents: () => null,
    snapshot: () => ({
      running: [...running],
      waiting: [...pending].flatMap(([sessionId, requests]) => requests.map((request) => ({ sessionId, ...request }))),
    }),
    listPendingApprovals: (sessionId) => pending.get(sessionId) ?? [],
    resolveApproval: (requestId, allow) => { resolved.push({ requestId, allow }); pending.clear(); },
    summarize: (sessionId) => new Promise((resolve) => { summaries.set(sessionId, resolve); }),
    describe: (sessionId) => (sessionId === 'deleted' ? null : { sessionId, projectName: `P-${sessionId}`, sessionName: `N-${sessionId}` }),
    store: {
      recordFinished: ({ sessionId, outcome, finishedAt }) => {
        const index = rows.findIndex((row) => row.sessionId === sessionId);
        if (index >= 0) rows.splice(index, 1);
        rows.unshift({ sessionId, outcome, finishedAt, summary: null, seen: false });
      },
      setSummary: ({ sessionId, finishedAt, summary, outcome }) => {
        const row = rows.find((entry) => entry.sessionId === sessionId && entry.finishedAt === finishedAt);
        if (row) Object.assign(row, { summary, outcome });
      },
      listUnseen: () => { if (storeFails) throw new Error('database is locked'); return unseen(); },
      markSeen: (sessionId) => { for (const row of rows) if (sessionId === null || row.sessionId === sessionId) row.seen = true; },
    },
    devices: {
      updatePresence: (_id, presence) => {
        if (presence.visible && presence.focused && presence.viewingSessionId) viewed.add(presence.viewingSessionId);
      },
      disconnect: () => {},
      list: () => [],
      pickSpeakers: () => speakers,
      isBeingViewed: (sessionId) => viewed.has(sessionId),
      setSelected: () => {},
      rename: () => {},
      forget: (deviceId) => { forgotten.push(deviceId); },
      isVoiceEnabled: () => true,
      setVoiceEnabled: () => {},
    },
    voice: {
      listVoices: async () => voices.listed,
      current: () => voices.chosen,
      select: async (id) => {
        const isKnown = voices.listed.some((voice) => voice.id === id);
        if (isKnown) voices.chosen = id;
        return isKnown;
      },
    },
    now: () => (clock += 1),
    announceWindowMs: 10_000,
  });

  const frames = new Map<string, Frame[]>();
  const connect = (id: string, overrides: Partial<AssistantPresence> = {}) => {
    frames.set(id, []);
    service.register(id, (frame) => { frames.get(id)!.push(frame as Frame); });
    service.receive(id, { type: 'presence', presence: {
      deviceId: id, deviceName: 'Máy tính', visible: true, focused: true, attentive: true, viewingSessionId: null, audioReady: true, ...overrides,
    } });
  };
  const flushPromises = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

  return {
    service, chatCalls, pending, running, resolved, viewed, forgotten, frames, connect, voices, flushPromises,
    failStore: (fails: boolean) => { storeFails = fails; },
    setSpeakers: (ids: string[]) => { speakers = ids; },
    tick: (ms: number) => { t.mock.timers.tick(ms); },
    summarize: async (sessionId: string, value: { summary: string; needsAttention: boolean } | null) => {
      summaries.get(sessionId)!(value);
      await flushPromises();
    },
    summaryAsked: (sessionId: string) => summaries.has(sessionId),
    state: (id = 'c1') => {
      t.mock.timers.tick(100);
      return frames.get(id)!.flatMap((frame) => (frame.type === 'state' ? [frame.state] : [])).at(-1)!;
    },
    /** The newest board the client holds, after the push delay. */
    board: (id = 'c1') => {
      t.mock.timers.tick(100);
      const states = frames.get(id)!.flatMap((frame) => (frame.type === 'state' ? [frame.state] : []));
      return states[states.length - 1].board;
    },
    spoken: (id = 'c1') => frames.get(id)!.flatMap((frame) => (frame.type === 'speak' ? [frame.text] : [])),
  };
}

const bash = (requestId: string, command = 'npm run build'): MonitorPendingApproval =>
  ({ requestId, toolName: 'Bash', input: { command }, receivedAt: 7 });

test('a finish is on the board at once, and its summary arrives later', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  const [item] = world.board().finished;
  assert.deepEqual([item.projectName, item.sessionName, item.summary], ['P-s1', 'N-s1', null]);
  await world.summarize('s1', { summary: 'Đã sửa lỗi.', needsAttention: false });
  assert.equal(world.board().finished[0].summary, 'Đã sửa lỗi.');
  world.tick(10_000);
  assert.deepEqual(world.spoken(), ['P-s1 xong. Đã sửa lỗi.']);
});

test('needsAttention moves a finished session to the failed group', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  await world.summarize('s1', { summary: 'Build lỗi.', needsAttention: true });
  assert.deepEqual([world.board().finished.length, world.board().failed.length], [0, 1]);
  world.tick(10_000);
  assert.deepEqual(world.spoken(), ['P-s1 cần bạn xem. Build lỗi.']);
});

test('a run that failed stays failed whatever its reply says', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.handleFinished({ sessionId: 's1', outcome: 'failed' });
  await world.summarize('s1', { summary: 'Đang làm dở.', needsAttention: false });
  assert.equal(world.board().failed.length, 1);
});

test('a failed summary still announces the project and its state', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  await world.summarize('s1', null);
  world.tick(10_000);
  assert.deepEqual(world.spoken(), ['P-s1 xong.']);
});

test('a session being viewed is marked seen and not announced', async (t) => {
  const world = createWorld(t);
  world.connect('c1', { viewingSessionId: 's1' });
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  assert.deepEqual(world.board().finished, []);
  assert.equal(world.summaryAsked('s1'), false, 'no summary is paid for');
  world.tick(20_000);
  assert.deepEqual(world.spoken(), []);
});

test('opening a session on any focused tab marks it seen', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.connect('c2');
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  assert.equal(world.board().finished.length, 1);
  world.service.receive('c2', { type: 'presence', presence: {
    deviceId: 'c2', deviceName: 'Điện thoại', visible: true, focused: true, attentive: true, viewingSessionId: 's1', audioReady: false,
  } });
  assert.deepEqual(world.board().finished, []);
  await world.summarize('s1', { summary: 'Xong.', needsAttention: false });
  world.tick(20_000);
  assert.deepEqual(world.spoken(), [], 'seen before it was spoken');
});

test('a session that runs again leaves the finished group', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  world.running.push({ sessionId: 's1', startedAt: 5, background: false });
  world.service.handleMonitorChange();
  assert.deepEqual(world.board().finished, []);
  assert.deepEqual(world.board().running.map((item) => item.sessionId), ['s1']);
});

test('a session waiting for approval is listed as waiting, not as running', (t) => {
  const world = createWorld(t);
  world.running.push({ sessionId: 's1', startedAt: 5, background: false });
  world.pending.set('s1', [bash('r1')]);
  world.connect('c1');
  assert.deepEqual(world.board().running, []);
  assert.deepEqual(world.board().waiting, [{
    sessionId: 's1', projectName: 'P-s1', sessionName: 'N-s1', requestId: 'r1',
    toolName: 'Bash', detail: 'npm run build', answerable: true, receivedAt: 7,
  }]);
});

test('an approval request is announced at once with the batch, unless answered first', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [bash('r1')]);
  world.service.handleApprovalRequested({ sessionId: 's1', ...bash('r1') });
  world.tick(10_000);
  assert.deepEqual(world.spoken(), ['P-s1 đang chờ bạn duyệt.']);

  world.pending.set('s1', [bash('r2')]);
  world.service.handleApprovalRequested({ sessionId: 's1', ...bash('r2') });
  world.pending.clear();
  world.tick(10_000);
  assert.equal(world.spoken().length, 1);
});

test('resolve-approval forwards the decision only for a listed, answerable request', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [bash('r1'), { ...bash('r2'), toolName: 'AskUserQuestion', input: { questions: [] } }]);
  world.service.receive('c1', { type: 'resolve-approval', requestId: 'unknown', allow: true });
  world.service.receive('c1', { type: 'resolve-approval', requestId: 'r2', allow: true });
  assert.deepEqual(world.resolved, []);
  world.service.receive('c1', { type: 'resolve-approval', requestId: 'r1', allow: true });
  assert.deepEqual(world.resolved, [{ requestId: 'r1', allow: true }]);
  assert.deepEqual(world.board().waiting, [], 'the answered request leaves the board before the next poll');
});

test('AskUserQuestion, ExitPlanMode and McpElicitation are not answerable', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [
    { ...bash('r1'), toolName: 'AskUserQuestion', input: { questions: [{ question: 'Dùng SQLite hay Postgres?' }] } },
    { ...bash('r2'), toolName: 'ExitPlanMode', input: { plan: '1. Sửa lỗi' } },
    { ...bash('r3'), toolName: 'McpElicitation', input: { message: 'Nhập mã' } },
  ]);
  world.service.handleMonitorChange();
  assert.deepEqual(world.board().waiting.map((item) => [item.answerable, item.detail]), [
    [false, 'Dùng SQLite hay Postgres?'], [false, '1. Sửa lỗi'], [false, 'Nhập mã'],
  ]);
});

test('a request longer than 2000 characters is not answerable', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [bash('r1', 'x'.repeat(2000)), bash('r2', 'x'.repeat(2001))]);
  world.service.handleMonitorChange();
  const [fits, tooLong] = world.board().waiting;
  assert.deepEqual([fits.answerable, fits.detail.length], [true, 2000]);
  assert.equal(tooLong.answerable, false);
  world.service.receive('c1', { type: 'resolve-approval', requestId: 'r2', allow: true });
  assert.deepEqual(world.resolved, []);
});

test('the detail shows exactly what is being approved', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [
    { ...bash('r1'), toolName: 'Edit', input: { file_path: 'a.ts', old_string: 'one\ntwo', new_string: 'three', replace_all: true } },
    { ...bash('r2'), toolName: 'Write', input: { file_path: 'b.ts', content: 'hello' } },
    { ...bash('r3'), toolName: 'mcp__mail__send', input: { to: 'a@example.com', body: 'Chào' } },
  ]);
  world.service.handleMonitorChange();
  assert.deepEqual(world.board().waiting.map((item) => item.detail), [
    'a.ts (mọi chỗ khớp)\n- one\n- two\n+ three',
    'b.ts\nhello',
    '{\n  "to": "a@example.com",\n  "body": "Chào"\n}',
  ]);
});

test('nothing the tool would be given is left out of the detail', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [
    { ...bash('r1'), input: { command: 'npm test', description: 'Chạy test', timeout: 60_000 } },
    { ...bash('r2'), input: { command: 'npm test', dangerouslyDisableSandbox: true } },
    { ...bash('r3'), toolName: 'mcp__ops__run', input: { host: 'production', command: 'restart app', description: 'x' } },
    { ...bash('r4'), toolName: 'Write', input: { file_path: 'b.ts', content: 'hello', mode: 'append' } },
  ]);
  world.service.handleMonitorChange();
  assert.deepEqual(world.board().waiting.map((item) => item.detail), [
    'npm test',
    'npm test\n{\n  "dangerouslyDisableSandbox": true\n}',
    '{\n  "host": "production",\n  "command": "restart app",\n  "description": "x"\n}',
    'b.ts\nhello\n{\n  "mode": "append"\n}',
  ]);
});

test('requests are listed in the order they arrived, so a new one never pushes an older one down', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.pending.set('s1', [{ ...bash('new'), receivedAt: 20 }]);
  world.pending.set('s2', [{ ...bash('old'), receivedAt: 10 }]);
  world.service.handleMonitorChange();
  assert.deepEqual(world.board().waiting.map((item) => item.requestId), ['old', 'new']);
});

test('a database error while pushing is logged, and the next push works', (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const world = createWorld(t);
  world.connect('c1');
  world.tick(100);
  world.failStore(true);
  world.service.handleMonitorChange();
  world.tick(100);
  assert.equal(log.mock.callCount(), 1);
  world.failStore(false);
  world.pending.set('s1', [bash('r1')]);
  world.service.handleMonitorChange();
  assert.equal(world.board().waiting.length, 1);
});

test('read-summary speaks only to the tab that asked', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.connect('c2');
  world.service.receive('c2', { type: 'read-summary' });
  assert.deepEqual(world.spoken('c2'), ['Không có gì mới.']);
  world.service.handleFinished({ sessionId: 's1', outcome: 'failed' });
  await world.summarize('s1', { summary: 'Build lỗi.', needsAttention: true });
  world.pending.set('s2', [bash('r1')]);
  world.service.receive('c2', { type: 'read-summary' });
  assert.equal(world.spoken('c2')[1], 'P-s2 đang chờ bạn duyệt. P-s1 cần bạn xem. Build lỗi.');
  assert.deepEqual(world.spoken('c1'), []);
});

test('speech goes to exactly the tabs pickSpeakers returns', async (t) => {
  const world = createWorld(t);
  for (const id of ['c1', 'c2', 'c3']) world.connect(id);
  world.setSpeakers(['c1', 'c3']);
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  await world.summarize('s1', null);
  world.tick(10_000);
  assert.deepEqual(['c1', 'c2', 'c3'].map((id) => world.spoken(id).length), [1, 0, 1]);
});

test('a session deleted meanwhile is dropped without an error', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.handleFinished({ sessionId: 'deleted', outcome: 'completed' });
  assert.deepEqual(world.board().finished, []);
});

test('changes within 100 ms are one push, and no change is no push', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.board();
  const states = () => world.frames.get('c1')!.filter((frame) => frame.type === 'state').length;
  const before = states();
  world.service.handleFinished({ sessionId: 's1', outcome: 'completed' });
  world.service.handleFinished({ sessionId: 's2', outcome: 'completed' });
  world.tick(100);
  assert.equal(states(), before + 1);
  world.service.handleMonitorChange();
  world.tick(100);
  assert.equal(states(), before + 1);
});

const maiAnh: AssistantVoice = { id: 'mai-anh', name: 'Mai Anh', description: 'Nữ · Bắc', isDefault: false };

test('a speak frame carries the chosen voice', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.voices.listed = [maiAnh];
  world.service.receive('c1', { type: 'set-voice', voice: 'mai-anh' });
  await world.flushPromises();
  world.service.receive('c1', { type: 'read-summary' });
  assert.deepEqual(world.frames.get('c1')!.filter((frame) => frame.type === 'speak'), [
    { type: 'speak', text: 'Không có gì mới.', voice: 'mai-anh' },
  ]);
  assert.equal(world.state().voice, 'mai-anh');
});

test('preview-voice speaks only to the tab that asked, and does not change the choice', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.connect('c2');
  world.service.receive('c2', { type: 'preview-voice', voice: 'mai-anh' });
  assert.deepEqual(world.frames.get('c2')!.filter((frame) => frame.type === 'speak'), [
    { type: 'speak', text: 'Xin chào, mình là trợ lý của bạn.', voice: 'mai-anh' },
  ]);
  assert.deepEqual(world.spoken('c1'), []);
  assert.equal(world.state().voice, null);
});

test('forget-device forgets that device', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  world.service.receive('c1', { type: 'forget-device', deviceId: 'old-phone' });
  assert.deepEqual(world.forgotten, ['old-phone']);
});

test('the voice list appears when the voice server is up, and goes when it is not', async (t) => {
  const world = createWorld(t);
  world.connect('c1');
  await world.flushPromises();
  assert.deepEqual(world.state().voices, []);
  world.voices.listed = [maiAnh];
  await world.service.refreshVoices();
  assert.deepEqual(world.state().voices, [maiAnh]);
  world.voices.listed = [];
  await world.service.refreshVoices();
  assert.deepEqual(world.state().voices, []);
});

test('the conversation with the assistant opens on request and is part of the state', (t) => {
  const { service, connect, state, chatCalls } = createWorld(t);
  connect('c1');
  assert.deepEqual(state().chats, []);
  service.receive('c1', { type: 'open-chat' });
  assert.equal(state().chats[0]?.sessionId, 'own');
  service.receive('c1', { type: 'add-chat' });
  service.receive('c1', { type: 'new-chat', sessionId: 'own' });
  service.receive('c1', { type: 'close-chat', sessionId: 'two' });
  service.receive('c1', { type: 'speak-next-reply', sessionId: 'own' });
  service.receive('c1', { type: 'start-call', sessionId: 'two' });
  service.receive('c1', { type: 'end-call' });
  service.disconnect('c1');
  assert.deepEqual(chatCalls, ['open', 'add', 'new own', 'close two', 'listen c1 own', 'call c1 two', 'hang up c1', 'left c1']);
});

test('what was remembered is listed and can be forgotten', (t) => {
  const { service, connect, state } = createWorld(t);
  connect('c1');
  assert.deepEqual(state().remembered.map((entry) => entry.label), ['Chạy npm test']);
  service.receive('c1', { type: 'forget-remembered', id: 'r1' });
  assert.deepEqual(state().remembered, []);
});

test('the assistant itself is neither running nor finished on the board, but its requests wait there', (t) => {
  const { service, connect, running, pending, board } = createWorld(t);
  connect('c1');
  running.push({ sessionId: 'own', startedAt: 1, background: false }, { sessionId: 's1', startedAt: 1, background: false });
  service.handleMonitorChange();
  assert.deepEqual(board().running.map((item) => item.sessionId), ['s1']);
  service.handleFinished({ sessionId: 'own', outcome: 'completed' });
  assert.deepEqual(board().finished, []);
  pending.set('own', [bash('r1')]);
  service.handleMonitorChange();
  assert.deepEqual(board().waiting.map((item) => item.sessionId), ['own']);
});

test('work the assistant handed out goes on the board, and the assistant reports it instead of the announcer', async (t) => {
  const { service, connect, summarize, board, tick, spoken } = createWorld(t);
  connect('c1');
  service.handleFinished({ sessionId: 'handed', outcome: 'completed' });
  await summarize('handed', { summary: 'Đã sửa.', needsAttention: false });
  tick(10_000);
  assert.deepEqual(board().finished.map((item) => item.summary), ['Đã sửa.']);
  assert.deepEqual(spoken(), []);
});

test('questions can be paused and brought back', (t) => {
  const { service, connect, state } = createWorld(t);
  connect('c1');
  service.receive('c1', { type: 'pause-asking' });
  assert.equal(state().askPausedUntil, 99);
  service.receive('c1', { type: 'resume-asking' });
  assert.equal(state().askPausedUntil, null);
});

test('reminders and notes are in the state, and what the page asks reaches the agenda', (t) => {
  const world = createWorld(t);
  world.connect('c1');
  const first = world.frames.get('c1')![0] as { state: AssistantState };
  assert.deepEqual(first.state.agenda, { reminders: [], notes: [{ id: 'n1', text: 'wifi', isPinned: true, updatedAt: 1 }], events: null });
  const before = world.chatCalls.length;
  world.service.receive('c1', { type: 'set-reminder', text: 'họp', dueAt: 5, repeat: null });
  world.service.receive('c1', { type: 'finish-reminder', id: 'a' });
  world.service.receive('c1', { type: 'snooze-reminder', id: 'a', minutes: 10 });
  world.service.receive('c1', { type: 'save-note', id: 'n1', text: 'mới', isPinned: false });
  world.service.receive('c1', { type: 'remove-agenda-item', id: 'n1' });
  assert.deepEqual(world.chatCalls.slice(before), ['remind undefined họp', 'done a', 'snooze a 10', 'note n1 mới', 'remove n1']);
});
