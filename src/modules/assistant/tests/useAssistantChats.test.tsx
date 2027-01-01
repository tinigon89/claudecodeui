import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { beforeEach, test } from 'vitest';

import { useAssistantChats } from '@/modules/assistant/hooks/useAssistantChats';
import type { AssistantChat } from '@/shared/types';

const chat = (number: number, isRunning = false, sessionId = `own${number}`): AssistantChat => ({
  number, name: `Trợ lý ${number}`, isRunning, sessionId, projectId: 'p', projectPath: '/ws', projectName: 'ws',
});
const renderChats = (chats: AssistantChat[], isPageOpen = true) =>
  renderHook((props: { chats: AssistantChat[]; isPageOpen: boolean }) => useAssistantChats(props.chats, props.isPageOpen), {
    initialProps: { chats, isPageOpen },
  });

beforeEach(() => localStorage.clear());

test('the picked assistant stays picked through a new conversation and a page load', () => {
  const { result, rerender } = renderChats([chat(1), chat(2)]);
  assert.equal(result.current.chat?.number, 1);
  act(() => result.current.selectChat(2));
  rerender({ chats: [chat(1), chat(2, false, 'anew')], isPageOpen: true });
  assert.equal(result.current.chat?.sessionId, 'anew');
  assert.equal(renderChats([chat(1), chat(2)]).result.current.chat?.number, 2);
  rerender({ chats: [chat(1)], isPageOpen: true });
  assert.equal(result.current.chat?.number, 1, 'one that was closed gives way to the first');
});

test('an assistant added here is picked when it arrives; one added elsewhere is not', () => {
  const { result, rerender } = renderChats([chat(1)]);
  rerender({ chats: [chat(1), chat(2)], isPageOpen: true });
  assert.equal(result.current.chat?.number, 1);
  act(() => result.current.selectNextAdded());
  rerender({ chats: [chat(1), chat(2, true)], isPageOpen: true });
  assert.equal(result.current.chat?.number, 1);
  rerender({ chats: [chat(1), chat(2), chat(3)], isPageOpen: true });
  assert.equal(result.current.chat?.number, 3);
});

test('an assistant that finished out of sight says so until it is looked at', () => {
  const { result, rerender } = renderChats([chat(1, true), chat(2, true)]);
  rerender({ chats: [chat(1), chat(2)], isPageOpen: true });
  assert.deepEqual(result.current.unseenNumbers, [2], 'the one in view was seen');
  rerender({ chats: [chat(1), chat(2)], isPageOpen: true });
  assert.deepEqual(result.current.unseenNumbers, [2]);
  act(() => result.current.selectChat(2));
  assert.deepEqual(result.current.unseenNumbers, []);

  rerender({ chats: [chat(1), chat(2, true)], isPageOpen: false });
  rerender({ chats: [chat(1), chat(2)], isPageOpen: false });
  assert.deepEqual(result.current.unseenNumbers, [2], 'the page was closed');
  rerender({ chats: [chat(1), chat(2)], isPageOpen: true });
  assert.deepEqual(result.current.unseenNumbers, []);
});
