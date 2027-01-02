import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import OpenElsewhereNotice from '@/modules/chat/composer/OpenElsewhereNotice';

/** A session open in an editor too must say so: neither program sees what the other adds to it. */

let answers: Record<string, unknown>;
const sessionOpenElsewhere = vi.fn();
const auth = vi.hoisted(() => ({ isMember: false }));
vi.mock('@/modules/auth', () => ({ useIsMember: () => auth.isMember }));
vi.mock('@/shared/api', () => ({ api: { sessionOpenElsewhere: (...args: unknown[]) => sessionOpenElsewhere(...args) } }));

const inEditor = (isWorking: boolean) => ({ program: 'editor', name: 'Antigravity IDE', isWorking });
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const text = () => screen.queryByRole('status')?.textContent ?? null;

beforeEach(() => {
  vi.useFakeTimers();
  auth.isMember = false;
  answers = {};
  sessionOpenElsewhere.mockReset();
  sessionOpenElsewhere.mockImplementation(async (id: string) => ({ ok: true, json: async () => ({ data: answers[id] ?? null }) }));
});
afterEach(() => vi.useRealTimers());

test('it names the program, follows what it does, and goes when it is closed there', async () => {
  answers.s1 = inEditor(true);
  render(<OpenElsewhereNotice sessionId="s1" provider="claude" />);
  await settle();
  assert.match(text() ?? '', /is working in Antigravity IDE/);
  answers.s1 = inEditor(false);
  await settle(10_000);
  assert.match(text() ?? '', /also open in Antigravity IDE.*reopen/);
  answers.s1 = null;
  await settle(10_000);
  assert.equal(text(), null);
});

test('once closed it stays away until something changes', async () => {
  answers.s1 = inEditor(false);
  render(<OpenElsewhereNotice sessionId="s1" provider="claude" />);
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await settle(10_000);
  assert.equal(text(), null);
  answers.s1 = inEditor(true);
  await settle(10_000);
  assert.match(text() ?? '', /is working/);
});

test('the answer for one chat never shows in another', async () => {
  answers.s1 = inEditor(false);
  const { rerender } = render(<OpenElsewhereNotice sessionId="s1" provider="claude" />);
  await settle();
  assert.ok(text());
  rerender(<OpenElsewhereNotice sessionId="s2" provider="claude" />);
  assert.equal(text(), null);
});

test('nothing is asked for a new chat, another agent or a member', async () => {
  const { rerender } = render(<OpenElsewhereNotice sessionId={null} provider="claude" />);
  rerender(<OpenElsewhereNotice sessionId="s1" provider="codex" />);
  auth.isMember = true;
  rerender(<OpenElsewhereNotice sessionId="s1" provider="claude" />);
  await settle(20_000);
  assert.equal(sessionOpenElsewhere.mock.calls.length, 0);
});
