import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import SessionOptions from '@/modules/sidebar/SessionOptions';
import SidebarHeader from '@/modules/sidebar/SidebarHeader';

const account = vi.hoisted(() => ({ isMember: false }));

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));
vi.mock('@/modules/sidebar/GitHubStarBadge', () => ({ default: () => null }));
vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      capabilities: async () => ({ json: async () => ({ success: true, data: { providers: [] } }) }),
    },
  },
}));

const t = ((key: string) => key) as TFunction;
const noop = () => {};

const renderHeader = () => render(
  <SidebarHeader
    isPWA={false}
    isMobile={false}
    isLoading={false}
    projectsCount={1}
    runningSessionsCount={0}
    archivedSessionsCount={0}
    isArchivedSessionsLoading={false}
    searchFilter=""
    onSearchFilterChange={noop}
    onClearSearchFilter={noop}
    searchMode="projects"
    onSearchModeChange={noop}
    onRefresh={noop}
    isRefreshing={false}
    onCreateProject={noop}
    onCollapseSidebar={noop}
    t={t}
  />,
);

const openSessionMenu = async () => {
  render(
    <SessionOptions
      sessionId="session-1"
      sessionName="Session one"
      provider="claude"
      projectId="project-1"
      isProcessing={false}
      isEditing={false}
      renameDraft=""
      onRenameDraftChange={noop}
      onStartEditingSession={noop}
      onCancelEditingSession={noop}
      onSaveEditingSession={noop}
      onArchiveSession={noop}
      onDeleteSession={noop}
      t={t}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Session options for Session one' }));
  });
};

beforeEach(() => {
  account.isMember = false;
});

test('an admin can create a project', () => {
  renderHeader();

  assert.ok(screen.getByTitle('tooltips.createProject'));
});

test('a member is offered no way to create a project', () => {
  account.isMember = true;
  const { container } = renderHeader();

  assert.equal(screen.queryByTitle('tooltips.createProject'), null);
  // The mobile header's button has no title, only its icon.
  assert.equal(container.querySelector('.lucide-folder-plus'), null);
});

test('a member can rename a session but not archive or delete it', async () => {
  account.isMember = true;
  await openSessionMenu();

  assert.ok(screen.getByRole('menuitem', { name: /Rename session/ }));
  assert.equal(screen.queryByRole('menuitem', { name: /Archive session/ }), null);
  assert.equal(screen.queryByRole('menuitem', { name: /Delete session/ }), null);
});
