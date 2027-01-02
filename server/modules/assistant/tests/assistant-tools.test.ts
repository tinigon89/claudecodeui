import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createAssistantAgenda } from '@/modules/assistant/services/assistant-agenda.service.js';
import { createAssistantTools, type AssistantToolActions } from '@/modules/assistant/services/assistant-tools.service.js';
import { moveToRecycleBin } from '@/modules/assistant/services/assistant-trash.service.js';
import type { AssistantNote, AssistantReminder } from '@/shared/types.js';

/** A Saturday, 09:00. */
const NOW = new Date(2027, 0, 2, 9).getTime();

/** The real agenda over a store in memory. */
function createAgenda() {
  const reminders = new Map<string, AssistantReminder & { removedAt: number | null }>();
  const notes = new Map<string, AssistantNote & { removedAt: number | null }>();
  return createAssistantAgenda({
    store: {
      listReminders: () => [...reminders.values()],
      saveReminder: (reminder) => { reminders.set(reminder.id, reminder); },
      listNotes: () => [...notes.values()],
      saveNote: (note) => { notes.set(note.id, note); },
      purgeRemovedBefore: () => undefined,
    },
    onRing: () => undefined,
    onChange: () => undefined,
    now: () => NOW,
  });
}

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
    agenda: createAgenda(),
    readEvents: async () => null,
    now: () => NOW,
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

test('a reminder is set by local time, changed, finished, removed and brought back', async () => {
  const agenda = createAgenda();
  await withTools({ agenda }, async (call) => {
    const set = JSON.parse((await call('set_reminder', { text: 'nộp báo cáo', at: '2027-01-04T08:00', repeat: 'weekly', weekdays: [7, 1] })).text);
    assert.deepEqual([set.next, set.repeat], ['thứ Hai 2027-01-04 08:00', { every: 'week', weekdays: [7, 1] }]);
    assert.deepEqual(agenda.list().reminders[0].repeat, { every: 'week', weekdays: [0, 1] });
    assert.match((await call('set_reminder', { id: set.id, at: '2027-01-10 07:30' })).text, /Chủ nhật 2027-01-10 07:30/);
    for (const at of ['3 giờ chiều', '2027-01-04', '2027-13-45T08:00', '2027-01-01T08:00']) {
      assert.equal((await call('set_reminder', { text: 'x', at })).isError, true, at);
    }
    assert.equal((await call('finish_reminder', { id: set.id, snoozeMinutes: 10 })).isError, true);
    assert.equal((await call('finish_reminder', { id: set.id })).isError, false);
    assert.equal(agenda.list().reminders.length, 1);
    assert.match((await call('remove_item', { id: set.id })).text, /Đã bỏ: nộp báo cáo/);
    assert.equal(agenda.list().reminders.length, 0);
    assert.match((await call('get_agenda', { includeRemoved: true })).text, /"removed"[\s\S]*nộp báo cáo/);
    assert.match((await call('remove_item', { id: set.id, restore: true })).text, /Đã lấy lại/);
    assert.equal(agenda.list().reminders.length, 1);
  });
});

test('the agenda tells what is near, how much comes later, and whether there is a calendar', async () => {
  const agenda = createAgenda();
  const day = (date: number, hour: number) => new Date(2027, 0, date, hour).getTime();
  agenda.setReminder({ text: 'hôm nay', dueAt: day(2, 15) });
  agenda.setReminder({ text: 'ngày mai', dueAt: day(3, 8) });
  await withTools({
    agenda,
    readEvents: async () => [
      { id: 'a', title: 'Họp', startAt: day(2, 10), endAt: day(2, 11), isAllDay: false, location: 'Phòng 2' },
      { id: 'b', title: 'Nghỉ', startAt: day(3, 0), endAt: day(4, 0), isAllDay: true, location: null },
    ],
  }, async (call) => {
    await call('save_note', { text: 'Mật khẩu wifi dán ở tủ', isPinned: true });
    const today = JSON.parse((await call('get_agenda', { days: 1 })).text);
    assert.deepEqual([today.now, today.reminders.map((entry: { text: string }) => entry.text), today.laterReminders], ['thứ Bảy 2027-01-02 09:00', ['hôm nay'], 1]);
    assert.deepEqual(today.events, [{ title: 'Họp', start: 'thứ Bảy 2027-01-02 10:00', end: 'thứ Bảy 2027-01-02 11:00', location: 'Phòng 2' }]);
    assert.deepEqual([today.notes[0].text, today.notes[0].isPinned], ['Mật khẩu wifi dán ở tủ', true]);
    const week = JSON.parse((await call('get_agenda')).text);
    assert.deepEqual([week.reminders.length, week.events[1]], [2, { title: 'Nghỉ', start: 'Chủ nhật 2027-01-03 00:00', allDay: true }]);
  });
  await withTools({}, async (call) => { assert.match((await call('get_agenda')).text, /Chưa nối lịch/); });
});
