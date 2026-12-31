import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import type { KeyboardEvent, RefObject } from 'react';
import { test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * Regression guard for #1367: a file added while the chat is open (an upload,
 * an agent edit, a terminal command) must be offered by the `@` dropdown the
 * next time the user types `@`, without a page reload or a project switch.
 * The files are searched for on the server, a query at a time.
 */

const searchFiles = vi.fn();

vi.mock('@/shared/api', () => ({
  api: { searchFiles: (...args: unknown[]) => searchFiles(...args) },
}));

const { useFileMentions } = await import('@/modules/chat/hooks/useFileMentions');

const ROOT = '/home/user/project';
const project: Project = { projectId: 'p1', displayName: 'project', fullPath: ROOT };

const fileEntry = (relativePath: string) => ({
  type: 'file', name: relativePath.split('/').pop(), path: `${ROOT}/${relativePath}`, relativePath,
});
const searchResponse = (paths: string[]) => ({
  ok: true, json: async () => ({ entries: paths.map(fileEntry), truncated: false }),
});
const queries = () => searchFiles.mock.calls.map((call) => (call[1] as { query: string }).query);

// A searchFiles response the test resolves by hand, to hold a request in flight.
const deferredResponse = () => {
  let resolve: (names: string[]) => void = () => {};
  const promise = new Promise<ReturnType<typeof searchResponse>>((resolvePromise) => {
    resolve = (names) => resolvePromise(searchResponse(names));
  });
  return { promise, resolve };
};

const keyEvent = (key: string) =>
  ({ key, preventDefault: () => {} }) as unknown as KeyboardEvent<HTMLTextAreaElement>;

const renderMentions = () => {
  const textareaRef: RefObject<HTMLTextAreaElement> = { current: null };
  const hook = renderHook(
    ({ input }: { input: string }) =>
      useFileMentions({ selectedProject: project, input, setInput: vi.fn(), textareaRef }),
    { initialProps: { input: '' } },
  );

  // Mirrors the composer: the input changes and the caret follows it.
  const type = (input: string) => {
    hook.rerender({ input });
    act(() => {
      hook.result.current.setCursorPosition(input.length);
    });
  };

  const shownNames = () => hook.result.current.filteredFiles.map((file) => file.name);

  return { ...hook, type, shownNames };
};

test('nothing is loaded until an `@` is typed, and each `@` asks the server again', async () => {
  searchFiles.mockReset();
  searchFiles.mockResolvedValueOnce(searchResponse(['a.txt']));
  searchFiles.mockResolvedValue(searchResponse(['a.txt', 'uploaded.txt']));

  const { type, shownNames } = renderMentions();
  type('hello');
  assert.equal(searchFiles.mock.calls.length, 0);

  type('@');
  await waitFor(() => assert.deepEqual(shownNames(), ['a.txt']));
  type('@ ');
  type('@ @');
  await waitFor(() => assert.deepEqual(shownNames(), ['a.txt', 'uploaded.txt']));
});

test('typing quickly sends one search, for the text as it stands', async () => {
  searchFiles.mockReset();
  searchFiles.mockResolvedValue(searchResponse(['src/chat/Composer.tsx']));

  const { type, shownNames } = renderMentions();
  type('@c');
  type('@ch');
  type('@chat/');

  await waitFor(() => assert.deepEqual(shownNames(), ['Composer.tsx']));
  assert.deepEqual(queries(), ['chat/']);
});

test('while a search is in flight only files matching the text as typed are offered', async () => {
  searchFiles.mockReset();
  searchFiles.mockResolvedValueOnce(searchResponse(['apple.txt', 'banana.txt']));
  const next = deferredResponse();
  searchFiles.mockReturnValueOnce(next.promise);

  const { type, shownNames } = renderMentions();
  type('@');
  await waitFor(() => assert.deepEqual(shownNames(), ['apple.txt', 'banana.txt']));

  type('@b');
  assert.deepEqual(shownNames(), ['banana.txt']);
  await waitFor(() => assert.equal(searchFiles.mock.calls.length, 2));
  assert.deepEqual(shownNames(), ['banana.txt']);

  await act(async () => {
    next.resolve(['banana.txt', 'deep/bonus.txt']);
  });
  await waitFor(() => assert.deepEqual(shownNames(), ['banana.txt', 'bonus.txt']));
});

test('an older search that lands after a newer one cannot overwrite it', async () => {
  searchFiles.mockReset();
  const older = deferredResponse();
  const newer = deferredResponse();
  searchFiles.mockReturnValueOnce(older.promise);
  searchFiles.mockReturnValueOnce(newer.promise);

  const { type, shownNames } = renderMentions();
  type('@');
  await waitFor(() => assert.equal(searchFiles.mock.calls.length, 1));
  type('@ ');
  type('@ @');
  await waitFor(() => assert.equal(searchFiles.mock.calls.length, 2));

  const olderSignal = (searchFiles.mock.calls[0][2] as { signal: AbortSignal }).signal;
  assert.equal(olderSignal.aborted, true);

  await act(async () => {
    newer.resolve(['newer.txt']);
  });
  await waitFor(() => assert.deepEqual(shownNames(), ['newer.txt']));
  await act(async () => {
    older.resolve(['older.txt']);
  });
  assert.deepEqual(shownNames(), ['newer.txt']);
});

test('a search that lands after Escape does not re-open the dropdown; typing on does', async () => {
  searchFiles.mockReset();
  const search = deferredResponse();
  searchFiles.mockReturnValueOnce(search.promise);
  searchFiles.mockResolvedValue(searchResponse(['new.txt']));

  const { result, type, shownNames } = renderMentions();
  type('mail me at foo@');
  await waitFor(() => assert.equal(searchFiles.mock.calls.length, 1));
  assert.equal(result.current.showFileDropdown, true);

  act(() => {
    result.current.handleFileMentionsKeyDown(keyEvent('Escape'));
  });
  assert.equal(result.current.showFileDropdown, false);
  await act(async () => {
    search.resolve(['a.txt', 'new.txt']);
    await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 0));
  });

  // Still dismissed, so the next Enter reaches the composer and sends the message.
  assert.equal(result.current.showFileDropdown, false);
  let enterHandled = true;
  act(() => {
    enterHandled = result.current.handleFileMentionsKeyDown(keyEvent('Enter'));
  });
  assert.equal(enterHandled, false);

  type('mail me at foo@ne');
  await waitFor(() => assert.deepEqual(shownNames(), ['new.txt']));
});
