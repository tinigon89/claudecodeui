import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceTabs from '@/modules/project-workspace/WorkspaceTabs';

const account = vi.hoisted(() => ({ isMember: false }));

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));
vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({ plugins: [{ name: 'stats', displayName: 'Stats', icon: 'icon.svg', enabled: true }] }),
  PluginIcon: () => null,
}));

const tabNames = () => {
  render(<WorkspaceTabs activeTab="chat" setActiveTab={() => {}} shouldShowTasksTab shouldShowBrowserTab />);
  return screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'));
};

beforeEach(() => {
  account.isMember = false;
});

test('an admin sees the shell, browser and plugin tabs', () => {
  assert.deepEqual(tabNames(), ['Chat', 'Shell', 'Files', 'Source Control', 'Browser', 'Tasks', 'Stats']);
});

test('a member sees neither shell, browser nor plugin tabs', () => {
  account.isMember = true;

  assert.deepEqual(tabNames(), ['Chat', 'Files', 'Source Control', 'Tasks']);
});
