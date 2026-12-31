import assert from 'node:assert/strict';

import { test } from 'vitest';

import { directoryRevealPaths } from '@/modules/file-tree/utils/revealDirectory';
import type { FileTreeNode } from '@/shared/types';

/**
 * Regression guard: an in-chat directory reference is written the way the model
 * wrote it — usually relative, sometimes absolute — while the file tree keys
 * every node by the absolute path the server emitted.
 */

const ROOT = '/home/odoo/workspace/personal';

const files = [
  {
    type: 'directory',
    name: 'decisions',
    path: `${ROOT}/decisions`,
    children: [{ type: 'file', name: '0001-first.md', path: `${ROOT}/decisions/0001-first.md` }],
  },
  {
    type: 'directory',
    name: 'src',
    path: `${ROOT}/src`,
    children: [
      {
        type: 'directory',
        name: 'modules',
        path: `${ROOT}/src/modules`,
        children: [{ type: 'file', name: 'index.ts', path: `${ROOT}/src/modules/index.ts` }],
      },
    ],
  },
  { type: 'file', name: 'README.md', path: `${ROOT}/README.md` },
] as unknown as FileTreeNode[];

/** Answers like the server: one folder at a time, by path. */
const listing = (tree: FileTreeNode[]) => async (path: string | null): Promise<FileTreeNode[] | null> => {
  const find = (nodes: FileTreeNode[]): FileTreeNode[] | null => {
    for (const node of nodes) {
      const found = node.path === path ? node.children ?? [] : find(node.children ?? []);
      if (found) return found;
    }
    return null;
  };
  return path === null ? tree : find(tree);
};

test('a relative reference resolves against the project root', async () => {
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, 'decisions/'), [`${ROOT}/decisions`]);
});

test('every ancestor of a nested reference is expanded, root first', async () => {
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, 'src/modules/'), [
    `${ROOT}/src`,
    `${ROOT}/src/modules`,
  ]);
});

test('an absolute reference inside the project resolves to the same paths', async () => {
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, `${ROOT}/src/modules`), [
    `${ROOT}/src`,
    `${ROOT}/src/modules`,
  ]);
});

test('a sibling directory that merely shares the root prefix expands nothing', async () => {
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, `${ROOT}-backup/src`), []);
});

test('a path outside the project, and the root itself, expand nothing', async () => {
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, '/etc/ssl'), []);
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, ROOT), []);
});

test('expansion stops at the last level the tree actually holds', async () => {
  // `dist/` is gitignored, so the tree never listed it.
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, 'src/dist/assets/'), [`${ROOT}/src`]);
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, 'README.md/'), []);
});

test('windows separators and a ./ prefix are levelled before matching', async () => {
  assert.deepEqual(await directoryRevealPaths(listing(files), ROOT, './src/modules'), [
    `${ROOT}/src`,
    `${ROOT}/src/modules`,
  ]);

  const windowsRoot = 'C:\\Users\\odoo\\personal';
  const windowsFiles = [
    {
      type: 'directory',
      name: 'src',
      path: 'C:\\Users\\odoo\\personal\\src',
      children: [],
    },
  ] as unknown as FileTreeNode[];
  assert.deepEqual(await directoryRevealPaths(listing(windowsFiles), windowsRoot, 'C:\\Users\\odoo\\personal\\src'), [
    'C:\\Users\\odoo\\personal\\src',
  ]);
});
