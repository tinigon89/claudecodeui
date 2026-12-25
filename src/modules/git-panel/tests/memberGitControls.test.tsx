import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import FileChangeItem from '@/modules/git-panel/changes/FileChangeItem';
import GitViewTabs from '@/modules/git-panel/GitViewTabs';

const account = vi.hoisted(() => ({ isMember: false }));

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));

const renderControls = () => render(
  <>
    <GitViewTabs activeView="changes" isHidden={false} changeCount={0} onChange={() => {}} />
    <FileChangeItem
      filePath="a.ts"
      status="M"
      isMobile={false}
      isExpanded={false}
      isSelected={false}
      wrapText
      onToggleSelected={() => {}}
      onToggleExpanded={() => {}}
      onOpenFile={() => {}}
      onToggleWrapText={() => {}}
      onRequestFileAction={() => {}}
    />
  </>,
);

beforeEach(() => {
  account.isMember = false;
});

test('an admin has the worktrees view and can discard a change', () => {
  const { container } = renderControls();

  assert.equal(screen.getAllByRole('tab').length, 5);
  assert.ok(container.querySelector('.lucide-trash2, .lucide-trash-2'));
});

test('a member has neither the worktrees view nor discard', () => {
  account.isMember = true;
  const { container } = renderControls();

  assert.equal(screen.getAllByRole('tab').length, 4);
  assert.equal(screen.queryByRole('tab', { name: /worktrees/i }), null);
  assert.equal(container.querySelector('.lucide-trash2, .lucide-trash-2'), null);
});
