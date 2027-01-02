import assert from 'node:assert/strict';
import test from 'node:test';

import { callCalendarTool, createAssistantCalendar, type CalendarServer } from '@/modules/assistant/services/assistant-calendar.service.js';
import type { AnyRecord } from '@/shared/types.js';

/** A program that speaks just enough MCP, with a log line in between as real ones print. */
const serverThat = (onCall: string): CalendarServer => ({
  command: process.execPath,
  args: ['-e', `
    const say = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
    let isReady = false;
    require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') { console.log('starting'); say({ id, result: {} }); }
      if (method === 'notifications/initialized') isReady = true;
      if (method === 'tools/call') { ${onCall} }
    });
  `],
  env: { CALENDAR_TEST: 'yes' },
});

test('a tool is called in a program of its own, and its answer comes back', async () => {
  const answer = await callCalendarTool(
    serverThat('say({ id, result: { structuredContent: { isReady, params, env: process.env.CALENDAR_TEST } } });'), 'list_events', { limit: 5 },
  );
  assert.deepEqual(answer, { isReady: true, params: { name: 'list_events', arguments: { limit: 5 } }, env: 'yes' });
});

test('a calendar that refuses, ends or cannot start is an error, never a wait', async () => {
  await assert.rejects(callCalendarTool(serverThat("say({ id, error: { message: 'locked' } });"), 'x', {}), /locked/);
  await assert.rejects(callCalendarTool(serverThat('say({ id, result: { isError: true } });'), 'x', {}), /could not read/);
  await assert.rejects(callCalendarTool(serverThat('process.exit(0);'), 'x', {}), /stopped/);
  await assert.rejects(callCalendarTool({ command: 'no-such-calendar-program', args: [] }, 'x', {}), /ENOENT/);
});

function createCalendar(answers: Array<AnyRecord | Error>, server: CalendarServer | null = { command: 'x', args: [] }) {
  const world = { now: 1_000_000, calls: 0, changes: 0, server };
  const calendar = createAssistantCalendar({
    readServer: () => world.server,
    callTool: async () => {
      const answer = answers[Math.min(world.calls, answers.length - 1)];
      world.calls += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    onChange: () => { world.changes += 1; },
    now: () => world.now,
  });
  return { calendar, world };
}

test('appointments are read as times of this machine; whole days start at its midnight', async () => {
  const { calendar } = createCalendar([{ events: [
    { id: 7, title: 'Họp', start: '2027-01-02T15:00:00+07:00', end: '2027-01-02T16:00:00+07:00', all_day: false, location: 'Phòng 2', status: 'CONFIRMED' },
    { id: 8, title: null, start: '2027-01-03T07:00:00+07:00', end: '2027-01-04T07:00:00+07:00', all_day: true, location: null },
    { id: 9, title: 'Đã hủy', start: '2027-01-02T15:00:00+07:00', status: 'CANCELLED' },
    { id: 10, title: 'Không giờ' }, null,
  ] }]);
  await calendar.refresh(0);
  const startAt = Date.parse('2027-01-02T08:00:00Z');
  assert.deepEqual(calendar.list(), [
    { id: `7:${startAt}`, title: 'Họp', startAt, endAt: startAt + 3_600_000, isAllDay: false, location: 'Phòng 2' },
    {
      id: `8:${Date.parse('2027-01-03T00:00:00Z')}`, title: '(không có tên)', isAllDay: true, location: null,
      startAt: new Date(2027, 0, 3).getTime(), endAt: new Date(2027, 0, 4).getTime(),
    },
  ]);
});

test('a reading that fails keeps the last one, and one that is recent is not repeated', async (t) => {
  const logged = t.mock.method(console, 'error', () => undefined);
  const { calendar, world } = createCalendar([{ events: [{ id: 1, title: 'Họp', start: '2027-01-02T15:00:00+07:00' }] }, new Error('busy')]);
  await Promise.all([calendar.refresh(60_000), calendar.refresh(60_000)]);
  await calendar.refresh(60_000);
  assert.deepEqual([world.calls, world.changes], [1, 1]);
  world.now += 60_000;
  await calendar.refresh(60_000);
  assert.deepEqual([world.calls, world.changes, calendar.list()?.length, logged.mock.callCount()], [2, 1, 1, 1]);
});

test('no connected calendar is told apart from an empty one', async () => {
  const { calendar, world } = createCalendar([{ events: [] }], null);
  await calendar.refresh(0);
  assert.deepEqual([calendar.list(), world.calls], [null, 0]);
  world.server = { command: 'x', args: [] };
  await calendar.refresh(0);
  assert.deepEqual(calendar.list(), []);
});
