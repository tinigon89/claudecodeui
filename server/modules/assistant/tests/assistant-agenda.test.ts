import assert from 'node:assert/strict';
import test from 'node:test';

import { createAssistantAgenda, findNextTime } from '@/modules/assistant/services/assistant-agenda.service.js';
import type { assistantAgendaDb } from '@/modules/database/index.js';
import type { AssistantReminder } from '@/shared/types.js';

const at = (month: number, day: number, hour = 8, minute = 0, year = 2027) => new Date(year, month - 1, day, hour, minute).getTime();
const MINUTE = 60_000;
/** A Saturday. */
const START = at(1, 2, 9);

function createAgenda() {
  const reminders = new Map<string, ReturnType<typeof assistantAgendaDb.listReminders>[number]>();
  const notes = new Map<string, ReturnType<typeof assistantAgendaDb.listNotes>[number]>();
  const rung: AssistantReminder[][] = [];
  const world = { now: START, changes: 0, purgedBefore: 0 };
  const agenda = createAssistantAgenda({
    store: {
      listReminders: () => [...reminders.values()],
      saveReminder: (reminder) => { reminders.set(reminder.id, reminder); },
      listNotes: () => [...notes.values()],
      saveNote: (note) => { notes.set(note.id, note); },
      purgeRemovedBefore: (time) => { world.purgedBefore = time; },
    },
    onRing: (due) => { rung.push(due); },
    onChange: () => { world.changes += 1; },
    now: () => world.now,
  });
  const set = (input: Parameters<typeof agenda.setReminder>[0]) => {
    const result = agenda.setReminder(input);
    assert.ok('value' in result, JSON.stringify(result));
    return result.value;
  };
  return { agenda, rung, world, set };
}

test('a repeated time follows the calendar', () => {
  const next = (from: number, repeat: Parameters<typeof findNextTime>[1], after = from) => findNextTime(from, repeat, after);
  assert.equal(next(at(1, 2), { every: 'day' }), at(1, 3));
  assert.equal(next(at(1, 2), { every: 'day' }, at(1, 10, 9)), at(1, 11));
  assert.equal(next(at(1, 2), { every: 'week' }), at(1, 9));
  // From Friday over the weekend to Monday.
  assert.equal(next(at(1, 8), { every: 'week', weekdays: [1, 2, 3, 4, 5] }), at(1, 11));
  // The 31st is the last day where there is none, and the 31st again afterwards.
  assert.equal(next(at(1, 31), { every: 'month', monthDay: 31 }), at(2, 28));
  assert.equal(next(at(2, 28), { every: 'month', monthDay: 31 }), at(3, 31));
  assert.equal(next(at(12, 31), { every: 'month', monthDay: 31 }), at(1, 31, 8, 0, 2028));
  assert.equal(next(at(2, 29, 8, 0, 2028), { every: 'year', monthDay: 29 }), at(2, 28, 8, 0, 2029));
  assert.equal(next(at(2, 28, 8, 0, 2031), { every: 'year', monthDay: 29 }), at(2, 29, 8, 0, 2032));
});

test('a reminder rings once at its time and is over when it is done', () => {
  const { agenda, rung, world, set } = createAgenda();
  const { id } = set({ text: ' gọi khách ', dueAt: START + MINUTE });
  agenda.tick();
  assert.equal(rung.length, 0);
  world.now += MINUTE;
  agenda.tick();
  agenda.tick();
  assert.deepEqual(rung.map((due) => due.map(({ text, ringingFor }) => [text, ringingFor])), [[['gọi khách', START + MINUTE]]]);
  assert.equal(agenda.list().reminders[0].ringingFor, START + MINUTE);
  agenda.finishReminder(id);
  assert.deepEqual(agenda.list().reminders, []);
});

test('what was missed rings once, all of it together, and one that repeats goes on', () => {
  const { agenda, rung, world, set } = createAgenda();
  const daily = set({ text: 'uống thuốc', dueAt: at(1, 2, 10), repeat: { every: 'day' } });
  set({ text: 'gọi khách', dueAt: at(1, 2, 11) });
  world.now = at(1, 5, 12);
  agenda.tick();
  assert.deepEqual(rung.map((due) => due.map(({ text }) => text)), [['uống thuốc', 'gọi khách']]);
  agenda.finishReminder(daily.id);
  const kept = agenda.list().reminders.find(({ id }) => id === daily.id)!;
  assert.deepEqual([kept.ringingFor, kept.dueAt], [null, at(1, 6, 10)]);
});

test('a snoozed reminder comes back, and only a ringing one can be snoozed', () => {
  const { agenda, rung, world, set } = createAgenda();
  const { id } = set({ text: 'họp', dueAt: START });
  assert.ok('error' in agenda.snoozeReminder(id, 10));
  agenda.tick();
  assert.ok('error' in agenda.snoozeReminder(id, 0));
  agenda.snoozeReminder(id, 10);
  const snoozed = agenda.list().reminders[0];
  assert.deepEqual([snoozed.ringingFor, snoozed.snoozedUntil], [null, START + 10 * MINUTE]);
  world.now += 9 * MINUTE;
  agenda.tick();
  assert.equal(rung.length, 1);
  world.now += MINUTE;
  agenda.tick();
  assert.equal(rung.length, 2);
});

test('a reminder needs words and a time to come; one that repeats starts at its next time', () => {
  const { agenda, set } = createAgenda();
  assert.ok('error' in agenda.setReminder({ text: '  ', dueAt: START + MINUTE }));
  assert.ok('error' in agenda.setReminder({ text: 'x' }));
  assert.ok('error' in agenda.setReminder({ text: 'x', dueAt: NaN }));
  assert.ok('error' in agenda.setReminder({ text: 'x', dueAt: START - 5 * MINUTE }));
  assert.ok('error' in agenda.setReminder({ id: 'không có', text: 'x', dueAt: START + MINUTE }));
  assert.equal(set({ text: 'báo cáo', dueAt: at(1, 2, 8), repeat: { every: 'week', weekdays: [1] } }).dueAt, at(1, 4, 8));
  // Asked for on a day that is not among the chosen ones.
  assert.equal(set({ text: 'báo cáo', dueAt: at(1, 3, 8), repeat: { every: 'week', weekdays: [3, 1] } }).dueAt, at(1, 4, 8));
});

test('changing a reminder keeps what is left out', () => {
  const { agenda, set } = createAgenda();
  const { id } = set({ text: 'họp', dueAt: at(1, 5), repeat: { every: 'day' } });
  assert.deepEqual([set({ id, text: 'họp nhóm' }).dueAt, set({ id, dueAt: at(1, 6) }).repeat], [at(1, 5), { every: 'day' }]);
  assert.deepEqual([set({ id, repeat: null }).text, agenda.list().reminders.length], ['họp nhóm', 1]);
  agenda.remove(id);
  assert.ok('error' in agenda.setReminder({ id, text: 'x' }));
});

test('the next reminder comes first, pinned notes before the newest', () => {
  const { agenda, world, set } = createAgenda();
  set({ text: 'sau', dueAt: at(1, 9) });
  set({ text: 'trước', dueAt: at(1, 3) });
  assert.deepEqual(agenda.list().reminders.map(({ text }) => text), ['trước', 'sau']);
  for (const note of [{ text: 'ghim', isPinned: true }, { text: 'cũ' }, { text: 'mới' }]) {
    world.now += MINUTE;
    agenda.saveNote(note);
  }
  assert.deepEqual(agenda.list().notes.map(({ text }) => text), ['ghim', 'mới', 'cũ']);
  // Unpinning alone does not make an old note new.
  world.now += MINUTE;
  agenda.saveNote({ id: agenda.list().notes[0].id, isPinned: false });
  assert.deepEqual(agenda.list().notes.map(({ text }) => text), ['mới', 'cũ', 'ghim']);
  assert.ok('error' in agenda.saveNote({ text: ' ' }));
});

test('what was removed is off the board, stays silent and can be brought back for a month', () => {
  const { agenda, rung, world, set } = createAgenda();
  const reminder = set({ text: 'họp', dueAt: at(1, 3), repeat: { every: 'day' } });
  const once = set({ text: 'một lần', dueAt: at(1, 3) });
  agenda.saveNote({ text: 'wifi' });
  const note = agenda.list().notes[0];
  for (const { id } of [reminder, once, note]) agenda.remove(id);
  assert.ok('error' in agenda.remove(note.id));
  assert.deepEqual([agenda.list().reminders, agenda.list().notes, agenda.listRemoved().length], [[], [], 3]);

  world.now = at(1, 5, 12);
  agenda.tick();
  assert.deepEqual(rung, []);
  agenda.restore(note.id);
  agenda.restore(reminder.id);
  assert.ok('error' in agenda.restore(once.id));
  assert.deepEqual([agenda.list().notes[0].text, agenda.list().reminders[0].dueAt], ['wifi', at(1, 6)]);

  agenda.purge();
  assert.equal(world.purgedBefore, world.now - 30 * 24 * 60 * MINUTE);
});

test('the 31st stays the 31st when it is changed in a short month', () => {
  const { agenda, world, set } = createAgenda();
  const { id } = set({ text: 'đóng tiền nhà', dueAt: at(1, 31), repeat: { every: 'month' } });
  world.now = at(1, 31, 9);
  agenda.tick();
  agenda.finishReminder(id);
  assert.equal(agenda.list().reminders[0].dueAt, at(2, 28));
  set({ id, text: 'đóng tiền nhà và điện', dueAt: at(2, 28, 10), repeat: { every: 'month' } });
  world.now = at(2, 28, 11);
  agenda.tick();
  assert.equal(agenda.list().reminders[0].dueAt, at(3, 31, 10));
});
