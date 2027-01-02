import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';

/**
 * The assistant reports on every session of the machine, which is the owner's;
 * the server refuses its socket to members. A member therefore sees neither its
 * sidebar entry nor its page, and the `/assistant` route shows the workspace.
 */

const account = vi.hoisted(() => ({ isMember: false }));

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));
vi.mock('@/modules/assistant', () => ({
  AssistantSidebarEntry: () => <button type="button">assistant entry</button>,
  AssistantPage: () => <div>assistant page</div>,
  AssistantReminderBar: () => null,
  AssistantSpeechNotice: () => null,
}));
vi.mock('@/modules/sidebar', () => ({ Sidebar: () => <div>project list</div> }));
vi.mock('@/modules/project-workspace/AssistantChatPanel', () => ({ default: () => null }));
vi.mock('@/modules/project-workspace/WorkspaceMain', () => ({ default: () => <div>workspace main</div> }));
vi.mock('@/shared/context/UiPreferencesContext', () => ({ useUiPreferences: () => ({ sidebarVisible: true }) }));
vi.mock('@/modules/project-workspace/context/ProjectsStateContext', () => ({
  useProjectSidebarState: () => ({ sidebarOpen: false, setSidebarOpen: () => {}, sidebarSharedProps: {} }),
  useProjectMainState: () => ({
    selectedProject: null,
    selectedSession: null,
    activeTab: 'chat',
    setActiveTab: () => {},
    setSidebarOpen: () => {},
    isLoadingProjects: false,
    openSettings: () => {},
    externalMessageUpdate: 0,
    newSessionTrigger: 0,
    registerOptimisticSession: () => {},
    handleProjectSelect: () => {},
    handleNewSession: () => {},
    refreshProjectsSilently: async () => {},
    renameSession: async () => {},
    routeSessionId: null,
  }),
}));

const { default: ProjectSidebarRegion } = await import('@/modules/project-workspace/ProjectSidebarRegion');
const { default: ProjectMainRegion } = await import('@/modules/project-workspace/ProjectMainRegion');

// Counts, not elements: a failing assertion would otherwise print a whole DOM node.
const renderAt = (pathname: string) => render(
  <MemoryRouter initialEntries={[pathname]}>
    <ProjectSidebarRegion isMobile={false} />
    <ProjectMainRegion isMobile={false} ws={null} sendMessage={() => {}} navigate={() => {}} />
  </MemoryRouter>,
);

beforeEach(() => {
  account.isMember = false;
});

test('an admin has the assistant entry, and its page on /assistant', () => {
  renderAt('/assistant');
  assert.equal(screen.queryAllByText('assistant entry').length, 1);
  assert.equal(screen.queryAllByText('assistant page').length, 1);
  assert.equal(screen.queryAllByText('workspace main').length, 0);
});

test('a member has no assistant entry, and /assistant shows the workspace', () => {
  account.isMember = true;
  renderAt('/assistant');
  assert.equal(screen.queryAllByText('assistant entry').length, 0);
  assert.equal(screen.queryAllByText('assistant page').length, 0);
  assert.equal(screen.queryAllByText('workspace main').length, 1);
  assert.equal(screen.queryAllByText('project list').length, 1);
});
