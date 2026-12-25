import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import SettingsSidebar from '@/modules/settings/SettingsSidebar';
import GitSettingsTab from '@/modules/settings/tabs/git-settings/GitSettingsTab';

const account = vi.hoisted(() => ({ isMember: false }));

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));
vi.mock('@/modules/settings/hooks/useGitSettings', () => ({
  useGitSettings: () => ({
    gitName: 'Owner',
    setGitName: () => {},
    gitEmail: 'owner@example.com',
    setGitEmail: () => {},
    isLoading: false,
    isSaving: false,
    saveStatus: null,
    saveGitConfig: () => {},
  }),
}));

// The desktop sidebar and the mobile pill bar list the same items.
const desktopItems = () => {
  const { container } = render(<SettingsSidebar activeTab="appearance" onChange={() => {}} />);
  return Array.from(container.querySelectorAll('nav button'), (button) => button.textContent);
};

beforeEach(() => {
  account.isMember = false;
});

test('an admin sees every settings section', () => {
  assert.equal(desktopItems().length, 11);
  assert.ok(desktopItems().includes('Members'));
});

test('a member sees exactly the five member sections', () => {
  account.isMember = true;

  assert.deepEqual(desktopItems(), ['Appearance', 'Git', 'Voice', 'Notifications', 'About']);
});

test('only an admin can save the git identity', () => {
  const admin = render(<GitSettingsTab />);
  assert.ok(screen.getByRole('button'));
  admin.unmount();

  account.isMember = true;
  render(<GitSettingsTab />);
  assert.equal(screen.queryByRole('button'), null);
  assert.equal((screen.getByDisplayValue('Owner') as HTMLInputElement).disabled, true);
});
