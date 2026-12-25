import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import MembersSettingsTab from '@/modules/settings/tabs/members-settings/MembersSettingsTab';
import type { Member } from '@/shared/types';

const PROJECTS = [
  { projectId: 'p1', displayName: 'Garden', fullPath: '/work/garden' },
  { projectId: 'p2', displayName: 'Recipes', fullPath: '/work/recipes' },
];

const ALICE: Member = {
  id: 2,
  username: 'alice',
  isActive: true,
  createdAt: '2026-12-01 10:00:00',
  lastLogin: null,
  projectIds: ['p1'],
};

type Call = { method: string; url: string; body: unknown };

let calls: Call[] = [];
// Lets a test replace the answer to one request; anything else uses the defaults.
let override: ((call: Call) => Response | undefined) | null = null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const fakeServer = async (url: string, options: RequestInit = {}) => {
  const call = {
    method: options.method ?? 'GET',
    url,
    body: typeof options.body === 'string' ? JSON.parse(options.body) : undefined,
  };
  calls.push(call);

  const replaced = override?.(call);
  if (replaced) return replaced;

  if (call.url === '/api/projects') return json(PROJECTS);
  if (call.method === 'GET') return json({ members: [ALICE] });
  if (call.method === 'DELETE') return new Response(null, { status: 204 });
  if (call.method === 'POST') {
    return json({ member: { ...ALICE, id: 3, username: (call.body as { username: string }).username, projectIds: [] } }, 201);
  }
  return json({ member: { ...ALICE, ...(call.body as Partial<Member>) } });
};

const writes = () => calls.filter((call) => call.method !== 'GET');

const fillNewMember = (username: string, password: string) => {
  const form = screen.getByRole('form', { name: 'Add member' });
  fireEvent.change(within(form).getByLabelText('Username'), { target: { value: username } });
  fireEvent.change(within(form).getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(within(form).getByRole('button', { name: 'Add member' }));
};

beforeEach(() => {
  calls = [];
  override = null;
  vi.stubGlobal('fetch', vi.fn(fakeServer));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('lists members with their status and shared projects', async () => {
  render(<MembersSettingsTab />);

  assert.ok(await screen.findByText('alice'));
  assert.ok(screen.getByText('Active'));
  assert.ok(screen.getByText('Never signed in'));
  assert.equal((await screen.findByRole('checkbox', { name: /Garden/ }) as HTMLInputElement).checked, true);
  assert.equal((screen.getByRole('checkbox', { name: /Recipes/ }) as HTMLInputElement).checked, false);
});

test('adding a member calls POST /api/members and lists them', async () => {
  render(<MembersSettingsTab />);
  await screen.findByText('alice');

  fillNewMember('  bobby  ', 'secret1');

  assert.ok(await screen.findByText('bobby'));
  assert.deepEqual(writes(), [
    { method: 'POST', url: '/api/members', body: { username: 'bobby', password: 'secret1' } },
  ]);
});

test('short credentials are refused before anything is sent', async () => {
  render(<MembersSettingsTab />);
  await screen.findByText('alice');

  fillNewMember('bo', 'secret1');
  assert.ok(screen.getByRole('alert'));
  fillNewMember('bobby', '12345');
  assert.ok(screen.getByRole('alert'));

  assert.deepEqual(writes(), []);
});

test("shows the server's message when adding fails", async () => {
  override = (call) => (call.method === 'POST'
    ? json({ success: false, error: { code: 'USERNAME_TAKEN', message: 'Username already exists' } }, 409)
    : undefined);
  render(<MembersSettingsTab />);
  await screen.findByText('alice');

  fillNewMember('alice', 'secret1');

  assert.equal((await screen.findByRole('alert')).textContent, 'Username already exists');
});

test('toggling a project calls PUT with the new set, keeping projects not listed', async () => {
  override = (call) => (call.method === 'GET' && call.url === '/api/members'
    ? json({ members: [{ ...ALICE, projectIds: ['p1', 'archived'] }] })
    : undefined);
  render(<MembersSettingsTab />);

  fireEvent.click(await screen.findByRole('checkbox', { name: /Recipes/ }));

  await waitFor(() => assert.deepEqual(writes(), [
    { method: 'PUT', url: '/api/members/2/projects', body: { projectIds: ['p1', 'archived', 'p2'] } },
  ]));
  await waitFor(() => assert.equal((screen.getByRole('checkbox', { name: /Recipes/ }) as HTMLInputElement).checked, true));
});

test('locks a member and resets their password', async () => {
  render(<MembersSettingsTab />);

  fireEvent.click(await screen.findByRole('button', { name: 'Lock' }));
  assert.ok(await screen.findByText('Locked'));

  fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
  fireEvent.change(screen.getByLabelText('New password for alice'), { target: { value: 'fresh-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save password' }));

  assert.ok(await screen.findByText('Password updated'));
  assert.deepEqual(writes(), [
    { method: 'PATCH', url: '/api/members/2', body: { isActive: false } },
    { method: 'PATCH', url: '/api/members/2', body: { password: 'fresh-secret' } },
  ]);
});

test('deletes only after the in-app confirmation', async () => {
  const nativeConfirm = vi.spyOn(window, 'confirm');
  render(<MembersSettingsTab />);

  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  assert.deepEqual(writes(), []);

  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete member' }));

  // assert.ok: a failing assert.equal would spend minutes printing the DOM node.
  await waitFor(() => assert.ok(!screen.queryByText('alice')));
  assert.deepEqual(writes(), [{ method: 'DELETE', url: '/api/members/2', body: undefined }]);
  assert.equal(nativeConfirm.mock.calls.length, 0);
});
