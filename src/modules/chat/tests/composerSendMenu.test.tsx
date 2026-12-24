import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ComposerSendMenu from '@/modules/chat/composer/ComposerSendMenu';

/**
 * While a turn is written, the send button stops being a one-tap Stop and
 * opens a menu of what to do with the message. The destructive choice is last
 * and red, so a tap on the first row can never stop anything.
 */

type SendMenuChoice = 'queue' | 'steer' | 'sideQuestion' | 'stop';

// Every test but the capability-gate ones draws the menu for a provider that
// answers side questions; the component's default is false until the
// capability matrix has loaded.
const renderMenu = (
  hasInput: boolean,
  supportsSideQuestions = true,
  canAbortSession = true,
) => {
  const onSelect = vi.fn<(choice: SendMenuChoice) => void>();
  const view = render(
    <ComposerSendMenu
      hasInput={hasInput}
      supportsSideQuestions={supportsSideQuestions}
      canAbortSession={canAbortSession}
      onSelect={onSelect}
    />,
  );
  return { ...view, onSelect };
};

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Send options' }));
  return screen.getByRole('menu');
};

// Menu rows may be drawn as `menuitem` or `menuitemradio`; their name leads
// with the label, followed by the description.
const items = (menu: HTMLElement) => Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
const labelOf = (item: HTMLElement) => {
  const text = item.textContent ?? '';
  for (const label of ['Queue', 'Side question', 'Stop']) {
    if (text.startsWith(label)) return label;
  }
  return text;
};
const item = (menu: HTMLElement, label: string) => {
  const found = items(menu).find((row) => labelOf(row) === label);
  assert.ok(found, `the menu has a "${label}" row`);
  return found;
};
const isDisabled = (row: HTMLElement) =>
  (row as HTMLButtonElement).disabled || row.getAttribute('aria-disabled') === 'true';
const looksDestructive = (row: HTMLElement) =>
  [row, ...Array.from(row.querySelectorAll<HTMLElement>('*'))]
    .some((element) => /destructive|red-/.test(element.getAttribute('class') ?? ''));

// The separator is the menu's only aria-hidden element outside a row (icons
// inside rows are aria-hidden too and do not count).
const separatorsBetween = (menu: HTMLElement, before: HTMLElement, after: HTMLElement) =>
  Array.from(menu.querySelectorAll<HTMLElement>('[aria-hidden="true"], [aria-hidden=""]'))
    .filter((element) => !element.closest('[role^="menuitem"]') && element.tagName.toLowerCase() !== 'svg')
    .filter((element) =>
      Boolean(before.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
      && Boolean(after.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING));

afterEach(() => {
  vi.restoreAllMocks();
});

test('the trigger is the send-options button, and the menu is closed until it is pressed', () => {
  renderMenu(true);

  assert.ok(screen.getByRole('button', { name: 'Send options' }));
  assert.ok(screen.queryByRole('menu') === null, 'the menu is closed');
});

test('while a turn is written the menu offers Queue, Side question and then Stop, Stop last and red', () => {
  renderMenu(true);
  const menu = open();

  assert.deepEqual(items(menu).map(labelOf), ['Queue', 'Side question', 'Stop']);
  const stop = item(menu, 'Stop');
  assert.ok(looksDestructive(stop), 'Stop is drawn as the destructive choice');
  assert.ok(!looksDestructive(item(menu, 'Queue')), 'Queue is not');
  assert.ok(!looksDestructive(item(menu, 'Side question')), 'Side question is not');
  assert.equal(separatorsBetween(menu, item(menu, 'Side question'), stop).length, 1, 'a separator sets Stop apart');
  assert.match(item(menu, 'Queue').textContent ?? '', /Send when this turn ends/);
  assert.match(item(menu, 'Side question').textContent ?? '', /Ask on the side now; the session never sees it/);
  assert.match(stop.textContent ?? '', /End the response being written/);
});

test('without input, Queue and Side question are disabled while a turn is written, and Stop stays enabled', () => {
  const { onSelect } = renderMenu(false);
  const menu = open();

  assert.ok(isDisabled(item(menu, 'Queue')));
  assert.ok(isDisabled(item(menu, 'Side question')));
  assert.ok(!isDisabled(item(menu, 'Stop')), 'stopping needs no input');

  fireEvent.click(item(menu, 'Queue'));
  fireEvent.click(item(menu, 'Side question'));
  assert.equal(onSelect.mock.calls.length, 0, 'a disabled row does nothing');

  fireEvent.click(item(menu, 'Stop'));
  assert.deepEqual(onSelect.mock.calls.map((args) => args.map((arg) => (typeof arg === 'string' ? arg : typeof arg))), [['stop']], 'Stop works with an empty composer');
});

// CodeRabbit comment 4478109479: `handleAbortSession` already no-ops when the
// session cannot be interrupted, so an enabled Stop row here looked
// actionable but did nothing — the same non-interruptible state the
// activity indicator's own Stop button already hides for.
test('while the session cannot be interrupted, Stop is disabled and a click does nothing', () => {
  const { onSelect } = renderMenu(true, true, false);
  const menu = open();

  const stop = item(menu, 'Stop');
  assert.ok(isDisabled(stop), 'Stop is disabled when the session cannot be interrupted');

  fireEvent.click(stop);
  assert.equal(onSelect.mock.calls.length, 0, 'a disabled Stop row does nothing');
});

test('with input, every row is enabled', () => {
  renderMenu(true);
  const menu = open();

  for (const row of items(menu)) {
    assert.ok(!isDisabled(row), `${labelOf(row)} is enabled`);
  }
});

const choicesFor: Array<[string, SendMenuChoice]> = [
  ['Queue', 'queue'],
  ['Side question', 'sideQuestion'],
  ['Stop', 'stop'],
];

for (const [label, choice] of choicesFor) {
  test(`${label} calls back once with "${choice}"`, () => {
    const { onSelect, unmount } = renderMenu(true);
    const menu = open();

    fireEvent.click(item(menu, label));

    // Mapped to strings first: an event passed along must not be deep-printed.
    assert.deepEqual(onSelect.mock.calls.map((args) => args.map((arg) => (typeof arg === 'string' ? arg : typeof arg))), [[choice]]);
    unmount();
  });
}

// The capability gate: a provider that cannot answer side questions (Cursor,
// or any provider before the capability matrix has loaded) gets no
// side-question row at all, not a disabled one.
test('without side-question support, a turn being written offers only Queue and Stop', () => {
  renderMenu(true, false);
  const menu = open();

  assert.deepEqual(items(menu).map(labelOf), ['Queue', 'Stop']);
  assert.ok(looksDestructive(item(menu, 'Stop')), 'Stop is still last and red');
});

test('without the supportsSideQuestions prop, the menu has no side-question row', () => {
  const onSelect = vi.fn<(choice: SendMenuChoice) => void>();
  render(<ComposerSendMenu hasInput onSelect={onSelect} />);
  const menu = open();

  assert.deepEqual(items(menu).map(labelOf), ['Queue', 'Stop'], 'the default is false until the matrix loads');
});

// The hint names the key that actually performs the row's action.
const hintOf = (row: HTMLElement) => row.querySelector('kbd')?.textContent ?? null;
const hintClass = (row: HTMLElement) => row.querySelector('kbd')?.className ?? '';

test('while a turn is written, Queue hints Enter and Stop hints esc', () => {
  renderMenu(true);
  const menu = open();

  assert.equal(hintOf(item(menu, 'Queue')), '↵');
  assert.equal(hintOf(item(menu, 'Stop')), 'esc');
});

test('with "send with Ctrl+Enter" on, Queue hints the Ctrl/⌘ form instead', () => {
  const onSelect = vi.fn<(choice: SendMenuChoice) => void>();
  render(
    <ComposerSendMenu hasInput supportsSideQuestions sendByCtrlEnter onSelect={onSelect} />,
  );
  const menu = open();

  assert.match(hintOf(item(menu, 'Queue')) ?? '', /^(Ctrl\+↵|⌘↵)$/);
});

test('every hint, wherever it appears, gates on hover and a fine pointer', () => {
  renderMenu(true);
  const menu = open();

  for (const label of ['Queue', 'Side question', 'Stop']) {
    const hint = hintClass(item(menu, label));
    assert.ok(hint.includes('[@media(hover:hover)_and_(pointer:fine)]:inline-block'), `${label}'s hint carries the gate, got: ${hint}`);
  }
});
