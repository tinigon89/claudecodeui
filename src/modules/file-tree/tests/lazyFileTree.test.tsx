import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { buildSearchTree } from '@/modules/file-tree/utils/fileTreeUtils';
import type { FileTreeSearchEntry, Project } from '@/shared/types';

/** The tree reads a folder when it is opened, never the whole project. */

const ROOT = '/work/app';
const directory = (relativePath: string) => ({
  type: 'directory', name: relativePath.split('/').pop(), path: `${ROOT}/${relativePath}`, relativePath,
});
const file = (relativePath: string) => ({ ...directory(relativePath), type: 'file' });

let folders: Record<string, unknown[]>;
const listDirectory = vi.fn();
const searchFiles = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    listDirectory: (...args: unknown[]) => listDirectory(...args),
    searchFiles: (...args: unknown[]) => searchFiles(...args),
  },
}));

const { default: FileTree } = await import('@/modules/file-tree/FileTree');

const project: Project = { projectId: 'p1', displayName: 'app', fullPath: ROOT, path: ROOT };
const readPaths = () => listDirectory.mock.calls.map((call) => call[1] as string | null);
const isShown = (text: string) => screen.queryByText(text) !== null;

beforeEach(() => {
  folders = {
    '': [directory('src'), directory('huge'), file('README.md')],
    [`${ROOT}/src`]: [directory('src/deep'), file('src/index.ts')],
    [`${ROOT}/src/deep`]: [file('src/deep/leaf.ts')],
  };
  listDirectory.mockReset();
  listDirectory.mockImplementation(async (_projectId: string, path: string | null) => {
    const entries = folders[path ?? ''];
    return entries
      ? { ok: true, json: async () => ({ entries, truncated: path === `${ROOT}/src/deep` }) }
      : { ok: false, status: 403, text: async () => JSON.stringify({ error: 'Permission denied' }) };
  });
  searchFiles.mockReset();
});

test('only the root is read at first, and a folder when it is opened', async () => {
  render(<FileTree selectedProject={project} />);
  await waitFor(() => assert.ok(isShown('README.md')));
  assert.deepEqual(readPaths(), [null]);

  fireEvent.click(screen.getByText('src'));
  await waitFor(() => assert.ok(isShown('index.ts')));
  assert.deepEqual(readPaths(), [null, `${ROOT}/src`]);
  assert.equal(isShown('leaf.ts'), false);

  // A folder with more entries than are listed says so.
  fireEvent.click(screen.getByText('deep'));
  await waitFor(() => assert.ok(isShown('leaf.ts')));
  assert.ok(screen.getByText(/items are shown|folderTruncated/));
});

test('an ignored entry is shown faded', async () => {
  folders[''] = [{ ...directory('node_modules'), isIgnored: true }, file('README.md')];
  render(<FileTree selectedProject={project} />);
  await waitFor(() => assert.ok(isShown('node_modules')));
  const isFaded = (name: string) => screen.getByText(name).closest('.opacity-50') !== null;
  assert.equal(isFaded('node_modules'), true);
  assert.equal(isFaded('README.md'), false);
});

test('a folder that cannot be read says why, and the rest of the tree stays', async () => {
  render(<FileTree selectedProject={project} />);
  await waitFor(() => assert.ok(isShown('huge')));
  fireEvent.click(screen.getByText('huge'));
  await waitFor(() => assert.ok(isShown('Permission denied')));
  assert.ok(isShown('README.md'));
});

test('a folder is read again when it is opened again, and refresh reads what is open', async () => {
  render(<FileTree selectedProject={project} />);
  await waitFor(() => assert.ok(isShown('src')));
  fireEvent.click(screen.getByText('src'));
  await waitFor(() => assert.ok(isShown('index.ts')));
  fireEvent.click(screen.getByText('src'));
  assert.equal(isShown('index.ts'), false);

  folders[`${ROOT}/src`] = [file('src/index.ts'), file('src/made-by-agent.ts')];
  fireEvent.click(screen.getByText('src'));
  await waitFor(() => assert.ok(isShown('made-by-agent.ts')));

  listDirectory.mockClear();
  folders[`${ROOT}/src`] = [file('src/after-refresh.ts')];
  fireEvent.click(screen.getByLabelText(/refresh/i));
  await waitFor(() => assert.ok(isShown('after-refresh.ts')));
  assert.deepEqual(readPaths(), [null, `${ROOT}/src`]);
});

test('a search asks the server, opens the way to each match and leaves the tree as it was', async () => {
  searchFiles.mockResolvedValue({
    ok: true,
    json: async () => ({ entries: [file('src/deep/leaf.ts'), directory('huge')], truncated: true }),
  });
  render(<FileTree selectedProject={project} />);
  await waitFor(() => assert.ok(isShown('README.md')));

  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'le' } });
  await waitFor(() => assert.ok(isShown('leaf.ts')));
  assert.equal(isShown('README.md'), false);
  assert.ok(screen.getByText(/matches are shown|searchTruncated/));
  assert.deepEqual(searchFiles.mock.calls[0].slice(0, 2), ['p1', { query: 'le' }]);
  // Finding something loads no folder.
  assert.deepEqual(readPaths(), [null]);

  fireEvent.change(box, { target: { value: '' } });
  await waitFor(() => assert.ok(isShown('README.md')));
  assert.equal(isShown('leaf.ts'), false);
});

test('search matches become a tree with server-style paths, folders first', () => {
  const entry = (type: string, relativePath: string) => ({
    type, name: relativePath.split('/').pop(), path: `C:\\w\\${relativePath.replace(/\//g, '\\')}`, relativePath,
  }) as FileTreeSearchEntry;
  const tree = buildSearchTree([entry('file', 'a/b/x.ts'), entry('file', 'a/a.ts'), entry('directory', 'a/b')]);

  assert.equal(tree.length, 1);
  assert.equal(tree[0].path, 'C:\\w\\a');
  assert.deepEqual(tree[0].children?.map((node) => [node.name, node.path]), [
    ['b', 'C:\\w\\a\\b'], ['a.ts', 'C:\\w\\a\\a.ts'],
  ]);
  assert.deepEqual(tree[0].children?.[0].children?.map((node) => node.name), ['x.ts']);
});
