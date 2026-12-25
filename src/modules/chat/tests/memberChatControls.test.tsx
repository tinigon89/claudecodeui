import assert from 'node:assert/strict';

import { act, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';
import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import { writeSelectedProvider } from '@/shared/selectedProvider';

const account = vi.hoisted(() => ({ isMember: false }));
const savedModes = vi.hoisted(() => [] as string[]);

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));
vi.mock('@/shared/api', () => {
  const empty = async () => ({ ok: true, json: async () => ({ success: false }) });
  return {
    api: {
      user: { preferences: empty, savePreferences: empty },
      providers: {
        models: empty,
        capabilities: empty,
        projectSelection: empty,
        setSessionActivePermissionMode: async (_provider: string, _sessionId: string, mode: string) => {
          savedModes.push(mode);
          return { ok: true };
        },
      },
    },
  };
});

const renderState = () => renderHook(() => useChatProviderState({ selectedSession: null, selectedProject: null }));

beforeEach(() => {
  localStorage.clear();
  account.isMember = false;
  savedModes.length = 0;
  writeSelectedProvider('codex');
});

test('an admin keeps their chosen provider and every mode', async () => {
  const { result } = renderState();
  await act(async () => {});

  assert.equal(result.current.provider, 'codex');
  assert.ok(result.current.availablePermissionModes.length > 1);
});

test('a member chats with Claude in accept-edits mode only', async () => {
  account.isMember = true;
  localStorage.setItem('permissionMode-last-claude', 'bypassPermissions');
  const { result } = renderState();
  await act(async () => {});

  assert.equal(result.current.provider, 'claude');
  assert.deepEqual(result.current.availablePermissionModes, ['acceptEdits']);
  assert.equal(result.current.permissionMode, 'acceptEdits');

  act(() => result.current.cyclePermissionMode());

  assert.equal(result.current.permissionMode, 'acceptEdits');
  assert.equal(localStorage.getItem('permissionMode-last-claude'), 'bypassPermissions');
  assert.deepEqual(savedModes, []);
});

test('the permission menu is disabled for a member', () => {
  account.isMember = true;
  render(
    <ComposerPermissionMenu
      permissionMode="acceptEdits"
      permissionModes={['acceptEdits']}
      onSelectPermissionMode={() => {}}
      provider="claude"
      providerLabel="Claude"
    />,
  );

  assert.equal((screen.getByRole('button') as HTMLButtonElement).disabled, true);
});
