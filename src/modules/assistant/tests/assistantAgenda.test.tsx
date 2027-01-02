import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { AssistantAgenda, AssistantReminder } from '@/shared/types';

/** What the user asked to be told, and what their day looks like. */

const actions = {
  setReminder: vi.fn(), finishReminder: vi.fn(), snoozeReminder: vi.fn(), saveNote: vi.fn(), removeAgendaItem: vi.fn(),
};
let assistant: Record<string, unknown>;
vi.mock('@/modules/assistant/context/AssistantProvider', () => ({ useAssistant: () => assistant }));

const { default: AssistantAgendaPanel } = await import('@/modules/assistant/AssistantAgendaPanel');
const { default: AssistantReminderBar } = await import('@/modules/assistant/AssistantReminderBar');

const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).getTime();
/** A Saturday. */
const NOW = at(2, 9, 20);
const reminder = (id: string, overrides: Partial<AssistantReminder>): AssistantReminder => ({
  id, text: id, dueAt: null, repeat: null, ringingFor: null, snoozedUntil: null, ...overrides,
});
const giveAgenda = (agenda: Partial<AssistantAgenda> | undefined, connected = true) => {
  assistant = { ...actions, connected, state: { agenda: agenda && { reminders: [], notes: [], events: null, ...agenda } } };
};
const show = (agenda: Partial<AssistantAgenda> | undefined, connected = true) => {
  giveAgenda(agenda, connected);
  return render(<AssistantAgendaPanel />);
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const calls = (action: keyof typeof actions) => actions[action].mock.calls.map(([first, second]) => (second === undefined ? first : [first, second]));
/** Each day's heading with the texts under it. */
const days = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => [
  heading.textContent, ...within(heading.parentElement!).getAllByRole('listitem').map((item) => item.textContent),
]);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  for (const action of Object.values(actions)) action.mockClear();
});
afterEach(() => vi.useRealTimers());

test('reminders and appointments stand together by day, what is far off under one heading', () => {
  show({
    reminders: [
      reminder('gọi khách', { dueAt: at(2, 15) }),
      reminder('hôm qua', { ringingFor: at(1, 8), dueAt: at(3, 8), repeat: { every: 'day' } }),
      reminder('báo cáo', { dueAt: at(4, 8), repeat: { every: 'week', weekdays: [0, 1] } }),
      reminder('đóng tiền', { dueAt: at(31, 8), repeat: { every: 'month', monthDay: 31 } }),
    ],
    events: [
      { id: 'a', title: 'Họp', startAt: at(2, 10), endAt: at(2, 11, 30), isAllDay: false, location: 'Phòng 2' },
      { id: 'b', title: 'Nghỉ', startAt: at(1, 0), endAt: at(3, 0), isAllDay: true, location: null },
      { id: 'c', title: 'Đã qua', startAt: at(1, 0), endAt: at(2, 0), isAllDay: true, location: null },
    ],
  });
  assert.deepEqual(days(), [
    ['Hôm nay', '08:00hôm quaĐang nhắc · Hằng ngày', 'Cả ngàyNghỉ', '10:00Họpđến 11:30 · Phòng 2', '15:00gọi khách'],
    ['Thứ 2, 04/01', '08:00báo cáoThứ 2, Chủ nhật hằng tuần'],
    ['Sau đó', '08:00đóng tiềnChủ nhật, 31/01 · Hằng tháng'],
  ]);
});

test('a page newer than its server shows no agenda; an empty one says how to begin', () => {
  const { container, unmount } = show(undefined);
  assert.equal(container.textContent, '');
  unmount();
  show({});
  assert.ok(screen.queryByText(/nhắc tôi gọi khách/));
});

test('a new reminder starts at the next full hour and is saved with its repeat', () => {
  show({});
  press('Thêm lời nhắc');
  assert.equal((screen.getByLabelText('Lúc') as HTMLInputElement).value, '2027-01-02T10:00');
  assert.equal((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled, true);
  type('Nhắc việc gì', ' gọi khách ');
  press('Lưu');
  press('Thêm lời nhắc');
  type('Nhắc việc gì', 'đứng dậy');
  type('Lúc', '2027-01-04T08:30');
  fireEvent.change(screen.getByLabelText('Lặp lại'), { target: { value: '2' } });
  press('Lưu');
  assert.deepEqual(calls('setReminder'), [
    { text: 'gọi khách', dueAt: at(2, 10), repeat: null },
    { text: 'đứng dậy', dueAt: at(4, 8, 30), repeat: { every: 'week', weekdays: [1, 2, 3, 4, 5] } },
  ]);
  assert.equal(screen.queryByLabelText('Lúc'), null);
});

test('a time that is over is refused, unless it repeats', () => {
  show({});
  press('Thêm lời nhắc');
  type('Nhắc việc gì', 'x');
  type('Lúc', '2027-01-02T08:00');
  press('Lưu');
  assert.match(screen.getByRole('alert').textContent ?? '', /đã qua/);
  assert.equal(actions.setReminder.mock.calls.length, 0);
  fireEvent.change(screen.getByLabelText('Lặp lại'), { target: { value: '1' } });
  press('Lưu');
  assert.deepEqual(calls('setReminder'), [{ text: 'x', dueAt: at(2, 8), repeat: { every: 'day' } }]);
});

test('changing the words keeps days only the assistant can choose', () => {
  show({ reminders: [reminder('báo cáo', { dueAt: at(4, 8), repeat: { every: 'week', weekdays: [1, 4] } })] });
  press(/^báo cáo/);
  type('Nhắc việc gì', 'nộp báo cáo');
  press('Lưu');
  assert.deepEqual(calls('setReminder'), [{ id: 'báo cáo', text: 'nộp báo cáo', dueAt: at(4, 8), repeat: { every: 'week', weekdays: [1, 4] } }]);
});

test('notes are added, changed and pinned, and the second press takes one off', () => {
  show({ notes: [{ id: 'n1', text: 'wifi', isPinned: true, updatedAt: 1 }, { id: 'n2', text: 'mua sữa', isPinned: false, updatedAt: 1 }] });
  press('Thêm ghi chú');
  type('Ghi chú', 'mới');
  press('Lưu');
  press('wifi');
  type('Ghi chú', 'wifi tủ');
  press('Lưu');
  press('Ghim: mua sữa');
  assert.deepEqual(calls('saveNote'), [
    { text: 'mới', isPinned: false }, { id: 'n1', text: 'wifi tủ', isPinned: true }, { id: 'n2', text: 'mua sữa', isPinned: true },
  ]);

  press('Bỏ: mua sữa');
  act(() => void vi.advanceTimersByTime(4000));
  assert.equal(screen.queryByRole('button', { name: 'Bỏ?' }), null);
  press('Bỏ: mua sữa');
  assert.equal(actions.removeAgendaItem.mock.calls.length, 0);
  press('Bỏ?');
  assert.deepEqual(calls('removeAgendaItem'), ['n2']);
});

test('the bar shows only what rings, and one answer is not taken for two', () => {
  const ringing = ['a', 'b', 'c'].map((id, index) => reminder(id, { ringingFor: index === 2 ? at(1, 8) : at(2, 9) }));
  giveAgenda({ reminders: [...ringing, reminder('sau', { dueAt: at(2, 15) })] });
  render(<AssistantReminderBar />);
  assert.equal(screen.getByRole('status').textContent, ['a09:00', 'b09:00', 'c08:00 · Thứ 6, 01/01'].map((text) => `${text}XongNhắc lại sau 10 phút`).join(''));
  const pressFirst = (name: string) => fireEvent.click(screen.getAllByRole('button', { name })[0]);
  pressFirst('Xong');
  pressFirst('Xong');
  assert.deepEqual(calls('finishReminder'), ['a']);
  act(() => void vi.advanceTimersByTime(1000));
  pressFirst('Nhắc lại sau 10 phút');
  assert.deepEqual(calls('snoozeReminder'), [['a', 10]]);
});

test('without a connection nothing can be answered, and with nothing due the bar is empty', () => {
  giveAgenda({ reminders: [reminder('a', { ringingFor: NOW })] }, false);
  const { unmount } = render(<AssistantReminderBar />);
  assert.ok(screen.getAllByRole('button').every((button) => (button as HTMLButtonElement).disabled));
  unmount();
  giveAgenda(undefined);
  render(<AssistantReminderBar />);
  assert.equal(screen.getByRole('status').textContent, '');
});
