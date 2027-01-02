import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { test, vi } from 'vitest';

let waitingCount = 0;
let hasState = true;
let ringing: Array<number | null> = [];
vi.mock('@/modules/assistant/context/AssistantProvider', () => ({
  useAssistant: () => ({
    state: hasState
      ? { board: { waiting: Array.from({ length: waitingCount }, () => ({})), running: [{}], finished: [{}], failed: [{}] }, agenda: { reminders: ringing.map((ringingFor) => ({ ringingFor })) } }
      : null,
  }),
}));

const { default: AssistantSidebarEntry } = await import('@/modules/assistant/AssistantSidebarEntry');

const show = (count: number, compact = false) => {
  waitingCount = count;
  const onOpen = vi.fn();
  const view = render(<AssistantSidebarEntry compact={compact} isActive={false} onOpen={onOpen} />);
  return { button: screen.getByRole('button'), onOpen, view };
};

test('the badge counts only what is waiting for the user, and is absent at zero', () => {
  const some = show(2);
  assert.equal(some.button.textContent, 'Trợ lý2');
  some.view.unmount();

  const none = show(0);
  assert.equal(none.button.textContent, 'Trợ lý');
  fireEvent.click(none.button);
  assert.equal(none.onOpen.mock.calls.length, 1);
  none.view.unmount();

  hasState = false;
  assert.equal(show(0).button.textContent, 'Trợ lý');
  hasState = true;
});

test('compact shows the icon with the accessible name "Trợ lý, 2 việc chờ bạn"', () => {
  const { view } = show(2, true);
  const button = screen.getByRole('button', { name: 'Trợ lý, 2 việc chờ bạn' });
  assert.equal(button.textContent, '2');
  view.unmount();
  show(0, true);
  assert.ok(screen.getByRole('button', { name: 'Trợ lý' }));
});

test('a reminder counts while it rings', () => {
  ringing = [5, null];
  assert.equal(show(1).button.textContent, 'Trợ lý2');
  ringing = [];
});
