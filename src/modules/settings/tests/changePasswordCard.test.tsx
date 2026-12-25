import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ChangePasswordCard from '@/modules/settings/tabs/ChangePasswordCard';

const server = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();

const submit = (current: string, next: string) => {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
};

beforeEach(() => {
  server.mockReset();
  vi.stubGlobal('fetch', server);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('sends both passwords and clears the form on success', async () => {
  server.mockResolvedValue(new Response(null, { status: 204 }));
  render(<ChangePasswordCard />);

  submit('old-secret', 'new-secret');

  assert.ok(await screen.findByText('Password changed'));
  const [url, options] = server.mock.calls[0];
  assert.equal(url, '/api/members/me/password');
  assert.equal(options.method, 'PUT');
  assert.deepEqual(JSON.parse(String(options.body)), { currentPassword: 'old-secret', newPassword: 'new-secret' });
  assert.equal((screen.getByLabelText('Current password') as HTMLInputElement).value, '');
});

test("shows the server's message when the current password is wrong", async () => {
  server.mockResolvedValue(new Response(JSON.stringify({
    success: false,
    error: { code: 'CURRENT_PASSWORD_INCORRECT', message: 'Current password is incorrect' },
  }), { status: 400 }));
  render(<ChangePasswordCard />);

  submit('wrong', 'new-secret');

  assert.equal((await screen.findByRole('alert')).textContent, 'Current password is incorrect');
});

test('refuses a short new password before sending', () => {
  render(<ChangePasswordCard />);

  submit('old-secret', '12345');

  assert.ok(screen.getByRole('alert'));
  assert.equal(server.mock.calls.length, 0);
});
