import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createFileTreeService } from '@/modules/file-tree/file-tree.service.js';
import type {
  FileTreeDirectoryEntry,
  FileTreeFileSystem,
  FileTreeServiceDependencies,
  FileTreeServices,
  FileTreeStats,
} from '@/shared/types.js';
import { AppError, resolveReadOnlyRootPath, validateWorkspacePath } from '@/shared/utils.js';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));

function createDirectoryEntry(name: string, directory: boolean): FileTreeDirectoryEntry {
  return {
    name,
    isDirectory: () => directory,
  };
}

/**
 * Adapts a path-keyed listing to the streaming directory contract so tests keep
 * describing directories as plain arrays.
 */
function createDirectoryReader(
  listDirectory: (directoryPath: string) => FileTreeDirectoryEntry[],
): FileTreeFileSystem['openDirectory'] {
  return async function* openDirectory(directoryPath) {
    yield* listDirectory(directoryPath);
  };
}

function createStats(directory: boolean, mode: number): FileTreeStats {
  return {
    size: directory ? 0 : 24,
    mtime: new Date('2026-01-02T03:04:05.000Z'),
    mode,
    isDirectory: () => directory,
    isFile: () => !directory,
    isSymbolicLink: () => false,
  };
}

function createFakeFileSystem(
  overrides: Partial<FileTreeFileSystem> = {},
): FileTreeFileSystem {
  const unexpectedOperation = async (): Promise<never> => {
    throw new Error('Unexpected File Tree filesystem operation');
  };

  return {
    access: unexpectedOperation,
    stat: unexpectedOperation,
    lstat: unexpectedOperation,
    openDirectory: () => ({
      [Symbol.asyncIterator]: () => ({ next: unexpectedOperation }),
    }),
    realpath: unexpectedOperation,
    readTextFile: unexpectedOperation,
    writeTextFile: unexpectedOperation,
    makeDirectory: unexpectedOperation,
    rename: unexpectedOperation,
    removeDirectory: unexpectedOperation,
    unlink: unexpectedOperation,
    copyFile: unexpectedOperation,
    createReadStream: () => Readable.from([]),
    ...overrides,
  };
}

function createDependencies(
  fileSystem: FileTreeFileSystem,
  projectRoot: string,
): FileTreeServiceDependencies {
  return {
    fileSystem,
    projects: {
      getProjectPathById: async () => projectRoot,
    },
    workspace: {
      rootPath: projectRoot,
      validatePath: async (candidatePath) => ({ valid: true, resolvedPath: candidatePath }),
      resolveReadOnlyRootPath: async () => null,
    },
    resolveMimeType: () => 'text/plain',
    fileSystemConcurrency: 4,
    logger: { error: () => undefined },
  };
}

test('listProjectFiles applies gitignore alongside hard directory exclusions', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const documentationDirectory = path.join(projectRoot, 'docs');
  const buildDocumentationDirectory = path.join(documentationDirectory, 'build');
  const gitDirectory = path.join(projectRoot, '.git');
  const nodeModulesDirectory = path.join(projectRoot, 'node_modules');
  const sourceDirectory = path.join(projectRoot, 'src');
  const readDirectories: string[] = [];
  const fileSystem = createFakeFileSystem({
    access: async () => undefined,
    readTextFile: async (filePath) => {
      assert.equal(filePath, path.join(projectRoot, '.gitignore'));
      return '*.log';
    },
    openDirectory: createDirectoryReader((directoryPath) => {
      readDirectories.push(directoryPath);
      if (directoryPath === projectRoot) {
        return [
          createDirectoryEntry('.git', true),
          createDirectoryEntry('node_modules', true),
          createDirectoryEntry('README.md', false),
          createDirectoryEntry('docs', true),
          createDirectoryEntry('src', true),
        ];
      }
      if (directoryPath === documentationDirectory) {
        return [createDirectoryEntry('build', true)];
      }
      if (directoryPath === buildDocumentationDirectory) {
        return [createDirectoryEntry('foo.md', false)];
      }
      if (directoryPath === sourceDirectory) {
        return [createDirectoryEntry('index.ts', false)];
      }
      return [];
    }),
    lstat: async (candidatePath) => createStats(
      candidatePath === documentationDirectory
        || candidatePath === buildDocumentationDirectory
        || candidatePath === sourceDirectory
        || candidatePath === gitDirectory
        || candidatePath === nodeModulesDirectory,
      0o754,
    ),
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  const tree = await service.listProjectFiles('project-1', { respectGitignore: true });

  assert.deepEqual(tree.map((entry) => entry.name), ['docs', 'src', 'README.md']);
  const documentationEntry = tree[0];
  assert.deepEqual(documentationEntry?.children?.map((entry) => entry.name), ['build']);
  assert.deepEqual(documentationEntry?.children?.[0]?.children?.map((entry) => entry.name), ['foo.md']);
  const sourceEntry = tree[1];
  assert.ok(sourceEntry);
  assert.equal(sourceEntry.type, 'directory');
  assert.equal(sourceEntry.permissions, '754');
  assert.equal(sourceEntry.permissionsRwx, 'rwxr-xr--');
  assert.deepEqual(sourceEntry.children?.map((entry) => entry.name), ['index.ts']);
  assert.equal(readDirectories.includes(gitDirectory), false);
  assert.equal(readDirectories.includes(nodeModulesDirectory), false);
});

test('listProjectFiles excludes gitignored entries only when requested', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const cacheDirectory = path.join(projectRoot, 'cache');
  const sourceDirectory = path.join(projectRoot, 'src');
  const readDirectories: string[] = [];
  const fileSystem = createFakeFileSystem({
    access: async () => undefined,
    readTextFile: async (filePath) => {
      assert.equal(filePath, path.join(projectRoot, '.gitignore'));
      return ['*.log', '!keep.log', 'cache/', 'src/generated.ts'].join('\n');
    },
    openDirectory: createDirectoryReader((directoryPath) => {
      readDirectories.push(directoryPath);
      if (directoryPath === projectRoot) {
        return [
          createDirectoryEntry('.gitignore', false),
          createDirectoryEntry('cache', true),
          createDirectoryEntry('ignored.log', false),
          createDirectoryEntry('keep.log', false),
          createDirectoryEntry('src', true),
        ];
      }
      if (directoryPath === cacheDirectory) {
        return [createDirectoryEntry('cached.txt', false)];
      }
      if (directoryPath === sourceDirectory) {
        return [
          createDirectoryEntry('generated.ts', false),
          createDirectoryEntry('index.ts', false),
        ];
      }
      return [];
    }),
    lstat: async (candidatePath) => createStats(
      candidatePath === cacheDirectory || candidatePath === sourceDirectory,
      0o644,
    ),
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  const tree = await service.listProjectFiles('project-1', { respectGitignore: true });

  assert.deepEqual(tree.map((entry) => entry.name), ['src', '.gitignore', 'keep.log']);
  assert.deepEqual(tree[0]?.children?.map((entry) => entry.name), ['index.ts']);
  assert.equal(readDirectories.includes(cacheDirectory), false);
});

test('listProjectFiles falls back to conventional directory names when no gitignore exists', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const documentationDirectory = path.join(projectRoot, 'docs');
  const buildDocumentationDirectory = path.join(documentationDirectory, 'build');
  const nodeModulesDirectory = path.join(projectRoot, 'node_modules');
  const readDirectories: string[] = [];
  const fileSystem = createFakeFileSystem({
    access: async () => undefined,
    readTextFile: async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    openDirectory: createDirectoryReader((directoryPath) => {
      readDirectories.push(directoryPath);
      if (directoryPath === projectRoot) {
        return [
          createDirectoryEntry('debug.log', false),
          createDirectoryEntry('docs', true),
          createDirectoryEntry('node_modules', true),
        ];
      }
      if (directoryPath === documentationDirectory) {
        return [
          createDirectoryEntry('build', true),
          createDirectoryEntry('guide.md', false),
        ];
      }
      if (directoryPath === buildDocumentationDirectory) {
        return [createDirectoryEntry('generated.md', false)];
      }
      return [];
    }),
    lstat: async (candidatePath) => createStats(candidatePath === documentationDirectory, 0o644),
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  const tree = await service.listProjectFiles('project-1', { respectGitignore: true });

  assert.deepEqual(tree.map((entry) => entry.name), ['docs', 'debug.log']);
  assert.deepEqual(tree[0]?.children?.map((entry) => entry.name), ['guide.md']);
  assert.equal(readDirectories.includes(nodeModulesDirectory), false);
  assert.equal(readDirectories.includes(buildDocumentationDirectory), false);
});

test('listProjectFiles rejects a tree that exceeds the server entry limit', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const fileSystem = createFakeFileSystem({
    access: async () => undefined,
    openDirectory: createDirectoryReader((directoryPath) => directoryPath === projectRoot
      ? Array.from({ length: 10_001 }, (_, index) => createDirectoryEntry(`file-${index}.txt`, false))
      : []),
    lstat: async () => createStats(false, 0o644),
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  await assert.rejects(
    service.listProjectFiles('project-1'),
    (error: unknown) => error instanceof AppError
      && error.code === 'FILE_TREE_TOO_LARGE'
      && error.statusCode === 413,
  );
});

test('listProjectFiles abandons a directory stream as soon as the entry limit is passed', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  let streamedEntries = 0;
  const fileSystem = createFakeFileSystem({
    access: async () => undefined,
    // Endless on purpose: the walk has to stop consuming the stream itself
    // instead of waiting for the directory listing to be materialized.
    openDirectory: async function* (directoryPath) {
      if (directoryPath !== projectRoot) {
        return;
      }
      for (let index = 0; ; index += 1) {
        streamedEntries += 1;
        yield createDirectoryEntry(`file-${index}.txt`, false);
      }
    },
    lstat: async () => createStats(false, 0o644),
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  await assert.rejects(
    service.listProjectFiles('project-1'),
    (error: unknown) => error instanceof AppError
      && error.code === 'FILE_TREE_TOO_LARGE'
      && error.statusCode === 413,
  );
  // The budget plus the single entry that proves it was exceeded.
  assert.equal(streamedEntries, 10_001);
});

test('listProjectFiles shares the entry limit across nested directories', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const firstDirectory = path.join(projectRoot, 'first');
  const secondDirectory = path.join(projectRoot, 'second');
  const directoryPaths = new Set([firstDirectory, secondDirectory]);
  const fileSystem = createFakeFileSystem({
    access: async () => undefined,
    openDirectory: createDirectoryReader((directoryPath) => {
      if (directoryPath === projectRoot) {
        return [
          createDirectoryEntry('first', true),
          createDirectoryEntry('second', true),
        ];
      }
      if (directoryPaths.has(directoryPath)) {
        return Array.from(
          { length: 5_000 },
          (_, index) => createDirectoryEntry(`${path.basename(directoryPath)}-${index}.txt`, false),
        );
      }
      return [];
    }),
    lstat: async (candidatePath) => createStats(directoryPaths.has(candidatePath), 0o644),
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  await assert.rejects(
    service.listProjectFiles('project-1'),
    (error: unknown) => error instanceof AppError
      && error.code === 'FILE_TREE_TOO_LARGE'
      && error.statusCode === 413,
  );
});

/** A project made of nested objects: `null` is a file, an object a directory. */
type FakeTree = { [name: string]: FakeTree | null };

function createProjectService(tree: FakeTree, gitignore?: string) {
  const projectRoot = path.resolve('file-tree-test-project');
  const readDirectories: string[] = [];
  const service = createFileTreeService(createDependencies(createFakeFileSystem({
    access: async () => undefined,
    // The project exists only here, so there is no real path to compare.
    realpath: async () => { throw new Error('no such path'); },
    readTextFile: async () => {
      if (gitignore === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return gitignore;
    },
    openDirectory: createDirectoryReader((directoryPath) => {
      const relativePath = path.relative(projectRoot, directoryPath);
      readDirectories.push(relativePath.split(path.sep).join('/'));
      let level: FakeTree | null | undefined = tree;
      for (const name of relativePath.split(path.sep).filter(Boolean)) level = level?.[name];
      if (!level) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return Object.entries(level).map(([name, child]) => createDirectoryEntry(name, child !== null));
    }),
    lstat: async () => createStats(false, 0o644),
  }), projectRoot));
  const search = async (query: string, options: { filesOnly?: boolean; limit?: number; signal?: AbortSignal } = {}) => {
    const { entries, truncated } = await service.searchProjectFiles('project-1', {
      query, filesOnly: false, limit: 200, ...options,
    });
    return { paths: entries.map((entry) => entry.relativePath), truncated };
  };
  return { projectRoot, readDirectories, service, search };
}

test('listProjectDirectory reads the one directory asked for, folders first', async () => {
  const { projectRoot, readDirectories, service } = createProjectService({
    'z.md': null,
    src: { 'b.ts': null, 'a.ts': null, deep: { 'c.ts': null } },
    dist: { 'x.js': null },
  }, 'dist/\n*.log');

  const root = await service.listProjectDirectory('project-1', null);
  assert.deepEqual(root.entries.map(({ name, type }) => [name, type]), [
    ['dist', 'directory'], ['src', 'directory'], ['z.md', 'file'],
  ]);
  assert.equal(root.entries[1].children, undefined);
  assert.equal(root.truncated, false);

  const source = await service.listProjectDirectory('project-1', path.join(projectRoot, 'src'));
  assert.deepEqual(source.entries.map((entry) => entry.path), ['deep', 'a.ts', 'b.ts'].map(
    (name) => path.join(projectRoot, 'src', name),
  ));
  assert.deepEqual(readDirectories, ['', 'src']);
});

test('listProjectDirectory marks what is ignored, and all that is inside it, but hides version control', async () => {
  const { service } = createProjectService({
    '.git': { HEAD: null },
    'a.log': null,
    'b.md': null,
    node_modules: { react: { 'index.js': null } },
    out: { 'report.md': null },
  }, 'out/\n*.log');
  const list = async (directoryPath: string | null) => (
    await service.listProjectDirectory('project-1', directoryPath)
  ).entries.map(({ name, isIgnored }) => [name, Boolean(isIgnored)]);

  assert.deepEqual(await list(null), [['node_modules', true], ['out', true], ['a.log', true], ['b.md', false]]);
  assert.deepEqual(await list('out'), [['report.md', true]]);
  assert.deepEqual(await list('node_modules/react'), [['index.js', true]]);
});

test('listProjectDirectory of a huge folder keeps its subfolders and says that files are missing', async () => {
  const files = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`f${index}.txt`, null]));
  const { service } = createProjectService({ ...files, zoo: {} });

  const { entries, truncated } = await service.listProjectDirectory('project-1', null);
  assert.equal(entries.length, 2_000);
  assert.equal(entries[0].name, 'zoo');
  assert.equal(truncated, true);
});

test('listProjectDirectory stays inside the project and reports a folder that is gone', async () => {
  const { projectRoot, readDirectories, service } = createProjectService({});
  await assert.rejects(
    service.listProjectDirectory('project-1', path.dirname(projectRoot)),
    (error: unknown) => error instanceof AppError && error.statusCode === 403,
  );
  assert.deepEqual(readDirectories, []);
  await assert.rejects(
    service.listProjectDirectory('project-1', 'gone'),
    (error: unknown) => error instanceof AppError && error.statusCode === 404,
  );
});

test('listProjectDirectory refuses a folder that a link leads out of the project', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const service = createFileTreeService(createDependencies(createFakeFileSystem({
    access: async () => undefined,
    realpath: async () => path.resolve('somewhere-else'),
  }), projectRoot));
  await assert.rejects(
    service.listProjectDirectory('project-1', path.join(projectRoot, 'link')),
    (error: unknown) => error instanceof AppError && error.statusCode === 403,
  );
});

test('searchProjectFiles finds files and folders by name, best match first', async () => {
  const { search } = createProjectService({
    docs: { 'my-button.md': null },
    src: { Button: { 'index.ts': null }, 'Button.tsx': null, deep: { button: null } },
    node_modules: { 'button.js': null },
    out: { 'button.js': null },
  }, 'out/');

  assert.deepEqual((await search('button')).paths, [
    'src/Button', 'src/deep/button', 'src/Button.tsx', 'docs/my-button.md',
  ]);
  // The name decides, unless the query is a path itself.
  assert.deepEqual((await search('src')).paths, ['src']);
  assert.deepEqual((await search('src\\deep')).paths, ['src/deep', 'src/deep/button']);
  assert.deepEqual((await search('nothing')).paths, []);
});

test('searchProjectFiles for files only also matches the path, and scattered letters last', async () => {
  const { search } = createProjectService({
    src: { 'util.ts': null, chat: { 'Composer.tsx': null } },
    'src-notes.md': null,
  });
  assert.deepEqual((await search('src', { filesOnly: true })).paths, [
    'src-notes.md', 'src/util.ts', 'src/chat/Composer.tsx',
  ]);
  assert.deepEqual((await search('scomp', { filesOnly: true })).paths, ['src/chat/Composer.tsx']);
  assert.deepEqual((await search('chat/composer.tsx', { filesOnly: true })).paths, ['src/chat/Composer.tsx']);
});

test('searchProjectFiles without a query gives the nearest files and does not walk on', async () => {
  const { readDirectories, search } = createProjectService({
    'a.md': null, 'b.md': null, 'c.md': null, src: { deep: { 'd.md': null } },
  });
  assert.deepEqual(await search('', { filesOnly: true, limit: 2 }), { paths: ['a.md', 'b.md'], truncated: true });
  assert.deepEqual(readDirectories, ['']);
});

test('searchProjectFiles stops when the request is dropped', async () => {
  const { readDirectories, search } = createProjectService({ 'a.md': null });
  await search('a', { signal: AbortSignal.abort() });
  assert.deepEqual(readDirectories, []);
});

test('readTextFile rejects traversal before invoking the filesystem adapter', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const readPaths: string[] = [];
  const fileSystem = createFakeFileSystem({
    readTextFile: async (filePath) => {
      readPaths.push(filePath);
      return 'should not be read';
    },
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  await assert.rejects(
    service.readTextFile('project-1', '../secret.txt'),
    (error: unknown) => error instanceof AppError
      && error.code === 'PATH_OUTSIDE_PROJECT'
      && error.statusCode === 403,
  );
  assert.deepEqual(readPaths, []);
});

test('readTextFile reports a directory as a client error, not a 500', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const fileSystem = createFakeFileSystem({
    readTextFile: async () => {
      const error = new Error('EISDIR: illegal operation on a directory, read');
      (error as NodeJS.ErrnoException).code = 'EISDIR';
      throw error;
    },
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  await assert.rejects(
    service.readTextFile('project-1', 'decisions'),
    (error: unknown) => error instanceof AppError
      && error.code === 'EISDIR'
      && error.statusCode === 400
      && error.message === 'Path is a directory, not a file',
  );
});

test('createEntry performs filesystem mutation only through the injected adapter', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  const targetPath = path.join(projectRoot, 'notes.txt');
  const writtenFiles: Array<{ filePath: string; content: string }> = [];
  const fileSystem = createFakeFileSystem({
    access: async (candidatePath) => {
      if (candidatePath === targetPath) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      }
    },
    writeTextFile: async (filePath, content) => {
      writtenFiles.push({ filePath, content });
    },
  });
  const service = createFileTreeService(createDependencies(fileSystem, projectRoot));

  const result = await service.createEntry({
    projectId: 'project-1',
    parentPath: projectRoot,
    type: 'file',
    name: 'notes.txt',
  });

  assert.equal(result.path, targetPath);
  assert.deepEqual(writtenFiles, [{ filePath: targetPath, content: '' }]);
});

/**
 * Builds the service against the real filesystem and the real workspace policy,
 * which is the only way to exercise the read-only roots: the whole guarantee
 * rests on `realpath` resolving symlinks before the comparison.
 */
function createRealFileSystemService(projectRoot: string, workspaceRoot = projectRoot): FileTreeServices {
  return createFileTreeService({
    fileSystem: {
      access: (candidatePath) => fsPromises.access(candidatePath),
      stat: (candidatePath) => fsPromises.stat(candidatePath),
      lstat: (candidatePath) => fsPromises.lstat(candidatePath),
      openDirectory: async function* (directoryPath) {
        yield* await fsPromises.opendir(directoryPath);
      },
      realpath: (candidatePath) => fsPromises.realpath(candidatePath),
      readTextFile: (filePath) => fsPromises.readFile(filePath, 'utf8'),
      writeTextFile: (filePath, content) => fsPromises.writeFile(filePath, content, 'utf8'),
      async makeDirectory(directoryPath, recursive) {
        await fsPromises.mkdir(directoryPath, { recursive });
      },
      rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
      async removeDirectory(directoryPath) {
        await fsPromises.rm(directoryPath, { recursive: true, force: true });
      },
      unlink: (filePath) => fsPromises.unlink(filePath),
      copyFile: (source, destination) => fsPromises.copyFile(source, destination),
      createReadStream: (filePath) => createReadStream(filePath),
    },
    projects: { getProjectPathById: async () => projectRoot },
    workspace: {
      rootPath: workspaceRoot,
      validatePath: (candidatePath) => validateWorkspacePath(candidatePath),
      resolveReadOnlyRootPath: (candidatePath) => resolveReadOnlyRootPath(candidatePath),
    },
    resolveMimeType: () => 'text/plain',
    fileSystemConcurrency: 4,
    logger: { error: () => undefined },
  });
}

test('the temp directory can be browsed and read, but never written to', async () => {
  const temporaryDirectory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'file-tree-tmp-'));
  const projectRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'file-tree-project-'));

  try {
    // The shape a task notification quotes: an agent's output file written to
    // the system temp directory, outside every project.
    await fsPromises.mkdir(path.join(temporaryDirectory, 'tasks'));
    const outputPath = path.join(temporaryDirectory, 'tasks', 'agent.output');
    await fsPromises.writeFile(outputPath, 'what the agent found', 'utf8');

    const service = createRealFileSystemService(projectRoot);

    const browsed = await service.browseWorkspace(temporaryDirectory);
    assert.deepEqual(browsed.suggestions.map((entry) => entry.name), ['tasks']);

    const opened = await service.readTextFile('project-1', outputPath);
    assert.equal(opened.content, 'what the agent found');

    const streamed = await service.openFile('project-1', outputPath);
    streamed.stream.destroy();

    // Read-only means read-only: nothing may be created or changed there.
    await assert.rejects(
      service.saveTextFile('project-1', outputPath, 'overwritten'),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    await assert.rejects(
      service.createWorkspaceFolder(path.join(temporaryDirectory, 'new-folder')),
      (error: unknown) => (error as AppError).code === 'INVALID_WORKSPACE_PATH',
    );
    await assert.rejects(
      service.createEntry({
        projectId: 'project-1',
        parentPath: path.join(temporaryDirectory, 'tasks'),
        type: 'file',
        name: 'planted.txt',
      }),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    await assert.rejects(
      service.renameEntry({ projectId: 'project-1', oldPath: outputPath, newName: 'renamed.output' }),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    const uploadedTemporaryPath = path.join(projectRoot, 'upload.tmp');
    await fsPromises.writeFile(uploadedTemporaryPath, 'upload', 'utf8');
    await assert.rejects(
      service.storeUploadedFiles({
        projectId: 'project-1',
        targetPath: path.join(temporaryDirectory, 'tasks'),
        relativePaths: [],
        requestedFileCount: 1,
        files: [{ originalName: 'upload.txt', temporaryPath: uploadedTemporaryPath, size: 6, mimeType: 'text/plain' }],
      }),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    await assert.rejects(
      service.deleteEntry({ projectId: 'project-1', targetPath: outputPath }),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    assert.deepEqual(await fsPromises.readdir(path.join(temporaryDirectory, 'tasks')), ['agent.output']);
    assert.equal(await fsPromises.readFile(outputPath, 'utf8'), 'what the agent found');
  } finally {
    await fsPromises.rm(temporaryDirectory, { recursive: true, force: true });
    await fsPromises.rm(projectRoot, { recursive: true, force: true });
  }
});

test('reading through a symlink out of the temp directory is still refused', async () => {
  const temporaryDirectory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'file-tree-tmp-'));
  const projectRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'file-tree-project-'));
  // The link target has to sit under no read-only root. Beside this file is
  // deterministic; a directory under `$HOME` lands under `/tmp` whenever a
  // test run isolates its home there, and the Claude projects directory is a
  // read-only root too.
  const outsideDirectory = await fsPromises.mkdtemp(path.join(testDirectory, 'file-tree-outside-'));

  try {
    assert.equal(await resolveReadOnlyRootPath(outsideDirectory), null);
    await fsPromises.writeFile(path.join(outsideDirectory, 'secret.txt'), 'secret', 'utf8');
    await fsPromises.symlink(outsideDirectory, path.join(temporaryDirectory, 'escape'));

    const service = createRealFileSystemService(projectRoot);
    await assert.rejects(
      service.readTextFile('project-1', path.join(temporaryDirectory, 'escape', 'secret.txt')),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
  } finally {
    await fsPromises.rm(temporaryDirectory, { recursive: true, force: true });
    await fsPromises.rm(projectRoot, { recursive: true, force: true });
    await fsPromises.rm(outsideDirectory, { recursive: true, force: true });
  }
});

test('a file in another folder of the workspace can be read, but never written to', async () => {
  // Both sit beside this file, outside every read-only root, for the reason
  // given in the symlink test above.
  const workspaceRoot = await fsPromises.mkdtemp(path.join(testDirectory, 'file-tree-workspace-'));
  const projectRoot = path.join(workspaceRoot, 'project');
  const siblingDirectory = path.join(workspaceRoot, '.runs', 'run-1');
  const outsideDirectory = await fsPromises.mkdtemp(path.join(testDirectory, 'file-tree-outside-'));

  try {
    await fsPromises.mkdir(projectRoot);
    await fsPromises.mkdir(siblingDirectory, { recursive: true });
    const reportPath = path.join(siblingDirectory, 'report.md');
    await fsPromises.writeFile(reportPath, 'what the run found', 'utf8');
    await fsPromises.writeFile(path.join(outsideDirectory, 'secret.txt'), 'secret', 'utf8');
    await fsPromises.symlink(outsideDirectory, path.join(workspaceRoot, 'escape'));

    const service = createRealFileSystemService(projectRoot, workspaceRoot);

    const opened = await service.readTextFile('project-1', reportPath);
    assert.equal(opened.content, 'what the run found');
    const streamed = await service.openFile('project-1', reportPath);
    streamed.stream.destroy();

    await assert.rejects(
      service.saveTextFile('project-1', reportPath, 'overwritten'),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    await assert.rejects(
      service.deleteEntry({ projectId: 'project-1', targetPath: reportPath }),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
    assert.equal(await fsPromises.readFile(reportPath, 'utf8'), 'what the run found');

    // A link inside the workspace does not open what lies outside it.
    await assert.rejects(
      service.readTextFile('project-1', path.join(workspaceRoot, 'escape', 'secret.txt')),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
    );
  } finally {
    await fsPromises.rm(workspaceRoot, { recursive: true, force: true });
    await fsPromises.rm(outsideDirectory, { recursive: true, force: true });
  }
});

// A member may use one shared project, so every read of theirs stays inside
// it: no workspace sibling, no temp log, no Claude transcript, and no link out.
test('a project-confined read opens only what lies inside the project', async () => {
  const workspaceRoot = await fsPromises.mkdtemp(path.join(testDirectory, 'file-tree-confined-'));
  const projectRoot = path.join(workspaceRoot, 'project');
  const siblingDirectory = path.join(workspaceRoot, 'other-project');
  const temporaryDirectory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'file-tree-confined-tmp-'));
  const confined = { confineToProject: true };

  try {
    await fsPromises.mkdir(path.join(projectRoot, 'src'), { recursive: true });
    await fsPromises.mkdir(siblingDirectory);
    const insidePath = path.join(projectRoot, 'src', 'index.ts');
    await fsPromises.writeFile(insidePath, 'shared code', 'utf8');
    const siblingPath = path.join(siblingDirectory, 'secret.txt');
    await fsPromises.writeFile(siblingPath, 'another project', 'utf8');
    const temporaryPath = path.join(temporaryDirectory, 'agent.output');
    await fsPromises.writeFile(temporaryPath, 'a temp log', 'utf8');
    // A junction needs no privilege on Windows; elsewhere the type is ignored.
    await fsPromises.symlink(siblingDirectory, path.join(projectRoot, 'escape'), 'junction');

    const service = createRealFileSystemService(projectRoot, workspaceRoot);

    // Inside the project, by relative or absolute path.
    assert.equal((await service.readTextFile('project-1', 'src/index.ts', confined)).content, 'shared code');
    assert.equal((await service.readTextFile('project-1', insidePath, confined)).content, 'shared code');
    const streamed = await service.openFile('project-1', insidePath, confined);
    streamed.stream.destroy();

    const isOutside = (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT'
      && (error as AppError).statusCode === 403;
    for (const outsidePath of [
      siblingPath,
      temporaryPath,
      '../other-project/secret.txt',
      path.join(projectRoot, 'escape', 'secret.txt'),
      'escape/secret.txt',
    ]) {
      await assert.rejects(service.readTextFile('project-1', outsidePath, confined), isOutside, outsidePath);
      await assert.rejects(service.openFile('project-1', outsidePath, confined), isOutside, outsidePath);
    }

    // A missing file inside the project is still a plain 404.
    await assert.rejects(
      service.readTextFile('project-1', 'src/missing.ts', confined),
      (error: unknown) => (error as AppError).statusCode === 404,
    );

    // Unconfined reads (the owner's) keep reaching the rest of the workspace.
    assert.equal((await service.readTextFile('project-1', siblingPath)).content, 'another project');
  } finally {
    await fsPromises.rm(workspaceRoot, { recursive: true, force: true });
    await fsPromises.rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('the owner can read a file anywhere on this machine, and still write only inside the project', async () => {
  const projectRoot = await fsPromises.mkdtemp(path.join(testDirectory, 'file-tree-owner-'));
  const outsideDirectory = await fsPromises.mkdtemp(path.join(testDirectory, 'file-tree-outside-'));
  const owner = { readAnywhere: true };

  try {
    const picturePath = path.join(outsideDirectory, 'icon.png');
    await fsPromises.writeFile(picturePath, 'a picture', 'utf8');
    const service = createRealFileSystemService(projectRoot);
    const failsWith = (statusCode: number) => (error: unknown) => (error as AppError).statusCode === statusCode;

    assert.equal((await service.readTextFile('project-1', picturePath, owner)).content, 'a picture');
    (await service.openFile('project-1', picturePath, owner)).stream.destroy();
    await assert.rejects(service.openFile('project-1', path.join(outsideDirectory, 'gone.png'), owner), failsWith(404));
    await assert.rejects(service.openFile('project-1', outsideDirectory, owner), failsWith(400));

    // Without being told so nothing opens, and a confined read stays confined.
    await assert.rejects(service.openFile('project-1', picturePath), failsWith(403));
    await assert.rejects(service.openFile('project-1', picturePath, { ...owner, confineToProject: true }), failsWith(403));
    await assert.rejects(service.saveTextFile('project-1', picturePath, 'x'), failsWith(403));
    await assert.rejects(service.deleteEntry({ projectId: 'project-1', targetPath: picturePath }), failsWith(403));
  } finally {
    await fsPromises.rm(projectRoot, { recursive: true, force: true });
    await fsPromises.rm(outsideDirectory, { recursive: true, force: true });
  }
});

test('reading anywhere does not reach another computer', async () => {
  const projectRoot = path.resolve('file-tree-test-project');
  // `stat` is not faked, so asking for it would fail with another error.
  const service = createFileTreeService(createDependencies(createFakeFileSystem(), projectRoot));
  for (const address of process.platform === 'win32' ? ['\\\\127.0.0.1\\nope\\a.png', '\\\\.\\pipe\\nope'] : ['//host/a.png']) {
    await assert.rejects(
      service.readTextFile('project-1', address, { readAnywhere: true }),
      (error: unknown) => (error as AppError).code === 'PATH_OUTSIDE_PROJECT',
      address,
    );
  }
});
