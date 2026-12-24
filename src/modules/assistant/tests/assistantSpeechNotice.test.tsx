import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

/** A report that could not be read must be seen on whatever page is open. */

const actions = { enableAudio: vi.fn(), dismissSpeechProblem: vi.fn() };
let speechProblem: string | null;
vi.mock('@/modules/assistant/context/AssistantProvider', () => ({ useAssistant: () => ({ ...actions, speechProblem }) }));

const { default: AssistantSpeechNotice } = await import('@/modules/assistant/AssistantSpeechNotice');

const show = (problem: string | null) => {
  speechProblem = problem;
  return render(<AssistantSpeechNotice />);
};

beforeEach(() => {
  for (const action of Object.values(actions)) {
    action.mockClear();
  }
});

test('nothing is shown while reports are read', () => {
  show(null);
  assert.equal(screen.getByRole('status').textContent, '');
  assert.equal(screen.queryByRole('button'), null);
});

test('a blocked report says so, and Bật tiếng turns sound on', () => {
  show('blocked');
  assert.match(screen.getByRole('status').textContent ?? '', /trình duyệt đang chặn âm thanh/);
  fireEvent.click(screen.getByRole('button', { name: 'Bật tiếng' }));
  assert.equal(actions.enableAudio.mock.calls.length, 1);
});

test('a device without a voice says so, and Đóng closes it', () => {
  show('no-voice');
  assert.match(screen.getByRole('status').textContent ?? '', /chưa có giọng đọc tiếng Việt/);
  assert.equal(screen.queryByRole('button', { name: 'Bật tiếng' }), null);
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  assert.equal(actions.dismissSpeechProblem.mock.calls.length, 1);
});
