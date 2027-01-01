import assert from 'node:assert/strict';

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import type { PendingPermissionRequest } from '@/shared/types';

/**
 * The assistant's conversation is the ordinary chat with two differences: the
 * server decides what may be remembered, and its permission mode is its own.
 */

vi.mock('@/shared/api', () => {
  const okJson = (data: unknown) => Promise.resolve({ ok: true, json: async () => data });
  const none = () => okJson({ success: true, data: null });
  return { api: {
    user: { preferences: () => okJson({ success: true, preferences: {} }), savePreferences: () => okJson({ success: true, preferences: {} }) },
    providers: {
      models: none, sessionActiveModel: none, setSessionActiveModel: none, setSessionActiveEffort: none,
      setSessionActivePermissionMode: none, projectSelection: none, createModel: none, updateModel: none, removeModel: none,
      capabilities: () => okJson({ success: true, data: { providers: [
        { provider: 'claude', permissionModes: ['default', 'auto', 'bypassPermissions'], defaultPermissionMode: 'default' },
      ] } }),
    },
  } };
});

const { default: PermissionRequestsBanner } = await import('@/modules/chat/composer/PermissionRequestsBanner');
const { useChatProviderState } = await import('@/modules/chat/hooks/useChatProviderState');

beforeEach(() => localStorage.clear());

const renderRequest = (always: string[], canPause = false) => {
  const request: PendingPermissionRequest = {
    requestId: 'r1', toolName: 'Bash', input: { command: 'npm test' }, context: { always, canPause },
  };
  const decide = vi.fn();
  const grant = vi.fn(() => ({ success: true }));
  const view = render(
    <PermissionRequestsBanner pendingPermissionRequests={[request]} handlePermissionDecision={decide} handleGrantToolPermission={grant} />,
  );
  return { ...view, decide, grant };
};

test('a rememberable request names what it covers, and remembering is left to the server', () => {
  const { getByText, container, decide, grant } = renderRequest(['Chạy npm test trong H:\\p']);
  assert.ok(getByText('Chạy npm test trong H:\\p'));
  assert.equal(container.querySelector('details')?.open, true, 'what is approved is in view');
  fireEvent.click(getByText('Always allow'));
  assert.deepEqual(decide.mock.calls, [['r1', { allow: true, rememberEntry: 'always' }]]);
  assert.equal(grant.mock.calls.length, 0, 'the rules of the other sessions stay as they are');
});

test('what must be asked every time offers no way to remember it', () => {
  const { getByText, queryByText, decide } = renderRequest([]);
  assert.equal(queryByText('Always allow'), null);
  assert.equal(queryByText('Allow & remember'), null);
  fireEvent.click(getByText('Allow once'));
  assert.deepEqual(decide.mock.calls, [['r1', { allow: true }]]);
});

test('the assistant can be told what to do instead when it is denied', () => {
  const { container, getByText, decide } = renderRequest([]);
  fireEvent.change(container.querySelector('input')!, { target: { value: 'chỉ xem thôi' } });
  fireEvent.click(getByText('Deny'));
  assert.equal(decide.mock.calls.length, 1);
  const [, decision] = decide.mock.calls[0] as unknown as [string, { allow: boolean; message: string }];
  assert.equal(decision.allow, false);
  assert.match(decision.message, /chỉ xem thôi/);
});

test('a mode of its own ignores the last one picked elsewhere, can be changed, and does not become theirs', async () => {
  localStorage.setItem('permissionMode-last-claude', 'bypassPermissions');
  const selectedSession = { id: 'own', __provider: 'claude' as const };
  const { result } = renderHook(() => useChatProviderState({ selectedSession, selectedProject: null, hasOwnPermissionMode: true }));
  await waitFor(() => assert.ok(result.current.availablePermissionModes.includes('auto')));
  assert.equal(result.current.permissionMode, 'default');
  act(() => result.current.selectPermissionMode('auto'));
  assert.equal(result.current.permissionMode, 'auto');
  assert.equal(localStorage.getItem('permissionMode-last-claude'), 'bypassPermissions');
});

test('one press allows a request and everything harmless for half an hour, where that is possible', () => {
  const { getByText, decide, unmount } = renderRequest([], true);
  fireEvent.click(getByText(/30 min/));
  assert.deepEqual(decide.mock.calls, [['r1', { allow: true, rememberEntry: 'pause' }]]);
  unmount();
  assert.equal(renderRequest([]).queryByText(/30 min/), null);
});
