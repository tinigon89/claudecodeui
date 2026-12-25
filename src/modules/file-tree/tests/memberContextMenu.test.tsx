import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import FileContextMenu from '@/modules/file-tree/FileContextMenu';

const account = vi.hoisted(() => ({ isMember: false }));

vi.mock('@/modules/auth', () => ({ useIsMember: () => account.isMember }));

const openMenu = () => {
  render(
    <FileContextMenu item={{ name: 'a.ts', type: 'file', path: 'a.ts' }} onDelete={() => {}}>
      <span>a.ts</span>
    </FileContextMenu>,
  );
  fireEvent.contextMenu(screen.getByText('a.ts'));
};

beforeEach(() => {
  account.isMember = false;
});

test('an admin can delete a file', () => {
  openMenu();

  assert.ok(screen.getByRole('menuitem', { name: 'Delete' }));
});

test('a member keeps the other file actions but not delete', () => {
  account.isMember = true;
  openMenu();

  assert.ok(screen.getByRole('menuitem', { name: 'Rename' }));
  assert.equal(screen.queryByRole('menuitem', { name: 'Delete' }), null);
});
