import assert from 'node:assert/strict';

import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { AuthProvider, ProtectedRoute, useAuth, useIsMember } from '@/modules/auth';
import '@/modules/i18n';

/**
 * A session published by login or register must know its role at once: nothing
 * reads the account again until the page is reloaded.
 */

let sessionUser: Record<string, unknown> = {};
let accountUser: Record<string, unknown> = {};
let requestedPaths: string[] = [];

let auth: ReturnType<typeof useAuth> | null = null;

function AuthProbe() {
  const value = useAuth();
  useEffect(() => {
    auth = value;
  });
  return null;
}

function Workspace() {
  return <div>{useIsMember() ? 'member workspace' : 'admin workspace'}</div>;
}

const signIn = async (action: 'login' | 'register') => {
  render(
    <AuthProvider>
      <AuthProbe />
      <ProtectedRoute>
        <Workspace />
      </ProtectedRoute>
    </AuthProvider>,
  );
  await act(async () => {});
  await act(async () => {
    await auth?.[action]('bob', 'secret12');
  });
};

beforeEach(() => {
  localStorage.clear();
  requestedPaths = [];
  accountUser = {};
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requestedPaths.push(url);
    const body = url === '/api/auth/status'
      ? { needsSetup: false }
      : url === '/api/auth/login' || url === '/api/auth/register'
        ? { token: 'header.payload.signature', user: sessionUser }
        : url === '/api/auth/user'
          ? { user: accountUser }
          // A new member has never onboarded.
          : url === '/api/user/onboarding-status'
            ? { hasCompletedOnboarding: false }
            : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('a member is a member from the moment they log in, and skips onboarding', async () => {
  sessionUser = { id: 2, username: 'bob', role: 'member' };

  await signIn('login');

  assert.ok(await screen.findByText('member workspace'));
  assert.equal(requestedPaths.includes('/api/auth/user'), false);
});

for (const action of ['login', 'register'] as const) {
  test(`${action} reads the account once when the server's answer has no role`, async () => {
    sessionUser = { id: 2, username: 'bob' };
    accountUser = { id: 2, username: 'bob', role: 'member' };

    await signIn(action);

    assert.ok(await screen.findByText('member workspace'));
    assert.equal(requestedPaths.filter((path) => path === '/api/auth/user').length, 1);
  });
}
