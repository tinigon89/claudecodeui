import assert from 'node:assert/strict';

import { render, renderHook, screen } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { test } from 'vitest';

import { ProtectedRoute, useIsMember } from '@/modules/auth';
import { AuthContext } from '@/modules/auth/context/AuthContext';

type AuthValue = NonNullable<ComponentProps<typeof AuthContext.Provider>['value']>;

const isMemberFor = (value: Partial<AuthValue>): boolean => renderHook(() => useIsMember(), {
  wrapper: ({ children }: { children: ReactNode }) => (
    <AuthContext.Provider value={{ isLoading: false, user: null, ...value } as AuthValue}>
      {children}
    </AuthContext.Provider>
  ),
}).result.current;

test('only an account whose role is member is a member', () => {
  assert.equal(isMemberFor({ user: { username: 'm', role: 'member' } }), true);
  assert.equal(isMemberFor({ user: { username: 'a', role: 'admin' } }), false);
  // Older servers report no role.
  assert.equal(isMemberFor({ user: { username: 'a' } }), false);
});

test('nothing is hidden while the account is loading, signed out or has no provider', () => {
  assert.equal(isMemberFor({ user: { username: 'm', role: 'member' }, isLoading: true }), false);
  assert.equal(isMemberFor({ user: null }), false);
  assert.equal(renderHook(() => useIsMember()).result.current, false);
});

test('a member who has not onboarded goes straight to the app', () => {
  render(
    <AuthContext.Provider
      value={{
        isLoading: false,
        needsSetup: false,
        hasCompletedOnboarding: false,
        user: { username: 'm', role: 'member' },
      } as AuthValue}
    >
      <ProtectedRoute>workspace</ProtectedRoute>
    </AuthContext.Provider>,
  );

  assert.ok(screen.getByText('workspace'));
});
