import path from 'node:path';

import ignore from 'ignore';

import type {
  FileTreeDirectoryEntry,
  FileTreeNode,
  FileTreeReadOptions,
  FileTreeSearchResult,
  FileTreeServiceDependencies,
  FileTreeServices,
  FileTreeUploadedFile,
} from '@/shared/types.js';
import {
  AppError,
  FORBIDDEN_WORKSPACE_PATHS,
  normalizeProjectPath,
  resolvePathUnderRoots,
} from '@/shared/utils.js';

// Never listed: what is inside belongs to the version control tool.
const VERSION_CONTROL_DIRECTORY_NAMES = new Set(['.git', '.svn', '.hg']);

const HARD_EXCLUDED_DIRECTORY_NAMES = new Set([
  'node_modules', ...VERSION_CONTROL_DIRECTORY_NAMES,
]);

const IGNORED_DIRECTORY_NAMES = new Set([
  ...HARD_EXCLUDED_DIRECTORY_NAMES,
  'dist', 'build', '.next', '.nuxt', '.cache', '.parcel-cache',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'venv', '.venv',
  'target', 'vendor',
  '.gradle', '.idea', 'coverage', '.nyc_output',
]);

const COMMON_WORKSPACE_DIRECTORY_NAMES = [
  'Desktop',
  'Documents',
  'Projects',
  'Development',
  'Dev',
  'Code',
  'workspace',
];

// File Tree consumes this guard when recursively listing a project so a very
// broad workspace (for example, a user's home directory) cannot exhaust the
// server heap before the browser has a chance to switch to a narrower project.
const MAXIMUM_FILE_TREE_ENTRIES = 10_000;

// The browser draws a row for each entry of an open folder. Every name is still
// read (up to the second number) and sorted first, so folders are never the
// ones left out.
const MAXIMUM_DIRECTORY_ENTRIES = 2_000;
const MAXIMUM_DIRECTORY_NAMES_READ = 100_000;

// A project of 100,000 entries takes a fraction of a second; this stops a walk
// over something like a whole drive, which then answers with what it has found.
const SEARCH_TIME_LIMIT_MS = 5_000;

/**
 * Whether an entry is shown. A caller that already has the path from the project
 * root (with `/` separators) passes it as `relativePath`, and may then pass it as
 * `entryPath` too: working it out for each of 100,000 entries is what costs time.
 */
type FileTreeEntryFilter = (entryPath: string, isDirectory: boolean, relativePath?: string) => boolean;

function includeEntryByHardExclusions(entryPath: string, isDirectory: boolean): boolean {
  return !isDirectory || !HARD_EXCLUDED_DIRECTORY_NAMES.has(path.basename(entryPath));
}

function includeEntryByFallbackDirectoryNames(entryPath: string, isDirectory: boolean): boolean {
  return includeEntryByHardExclusions(entryPath, isDirectory)
    && (!isDirectory || !IGNORED_DIRECTORY_NAMES.has(path.basename(entryPath)));
}

function createFileTreeError(message: string, statusCode: number, code: string): AppError {
  return new AppError(message, { statusCode, code });
}

function readErrorCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : null;
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function permissionBitsToRwx(permissionBits: number): string {
  const read = permissionBits & 4 ? 'r' : '-';
  const write = permissionBits & 2 ? 'w' : '-';
  const execute = permissionBits & 1 ? 'x' : '-';
  return read + write + execute;
}

function compareTreeEntries(
  left: { name: string; type: FileTreeNode['type'] },
  right: { name: string; type: FileTreeNode['type'] },
): number {
  if (left.type !== right.type) {
    return left.type === 'directory' ? -1 : 1;
  }
  return left.name.localeCompare(right.name);
}

/** Whether every letter of `letters` occurs in `text` in that order, as when typing the initials of a path. */
function hasLettersInOrder(text: string, letters: string): boolean {
  let position = -1;
  for (const letter of letters) {
    position = text.indexOf(letter, position + 1);
    if (position === -1) return false;
  }
  return letters.length > 0;
}

/** How well an entry matches a lower-case query, 0 being best; null when it does not match. */
function rankSearchMatch(
  name: string,
  relativePath: string,
  query: string,
  filesOnly: boolean,
): number | null {
  const lowerName = name.toLowerCase();
  const lowerPath = relativePath.toLowerCase();
  if (lowerPath === query || lowerPath.endsWith(`/${query}`)) return 0;
  if (lowerName.startsWith(query)) return 1;
  if (lowerName.includes(query)) return 2;
  if ((filesOnly || query.includes('/')) && lowerPath.includes(query)) return 3;
  return filesOnly && hasLettersInOrder(lowerPath, query.replace(/\s+/g, '')) ? 4 : null;
}

const SEARCH_RANK_COUNT = 5;

function validateFilename(name: string): void {
  if (!name.trim()) {
    throw createFileTreeError('Filename cannot be empty', 400, 'INVALID_FILENAME');
  }

  if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) {
    throw createFileTreeError('Filename contains invalid characters', 400, 'INVALID_FILENAME');
  }

  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name)) {
    throw createFileTreeError('Filename is a reserved name', 400, 'INVALID_FILENAME');
  }

  if (/^\.+$/.test(name)) {
    throw createFileTreeError('Filename cannot be only dots', 400, 'INVALID_FILENAME');
  }
}

function resolvePathInsideProject(projectRoot: string, targetPath: string): string {
  const resolvedPath = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(projectRoot, targetPath);
  const normalizedProjectRoot = path.resolve(projectRoot) + path.sep;

  if (!resolvedPath.startsWith(normalizedProjectRoot)) {
    throw createFileTreeError('Path must be under project root', 403, 'PATH_OUTSIDE_PROJECT');
  }

  return resolvedPath;
}

/** Not another computer: on Windows, opening `\\host\share` signs in to whatever host a path names. */
function isLocalPath(absolutePath: string): boolean {
  return process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(absolutePath) : !absolutePath.startsWith('//');
}

function expandWorkspacePath(workspaceRoot: string, inputPath: string): string {
  if (inputPath === '~') {
    return workspaceRoot;
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(workspaceRoot, inputPath.slice(2));
  }
  return inputPath;
}

function createConcurrencyLimiter(maximumConcurrency: number) {
  let activeOperations = 0;
  const pendingOperations: Array<() => void> = [];

  async function acquire(): Promise<void> {
    if (activeOperations < maximumConcurrency) {
      activeOperations += 1;
      return;
    }

    await new Promise<void>((resolve) => {
      pendingOperations.push(resolve);
    });
  }

  function release(): void {
    const nextOperation = pendingOperations.shift();
    if (nextOperation) {
      nextOperation();
      return;
    }

    activeOperations = Math.max(0, activeOperations - 1);
  }

  return { acquire, release };
}

function mapFileSystemError(
  error: unknown,
  messages: Partial<Record<string, { message: string; statusCode: number }>>,
): never {
  const errorCode = readErrorCode(error);
  const mappedError = errorCode ? messages[errorCode] : undefined;
  if (mappedError) {
    throw createFileTreeError(mappedError.message, mappedError.statusCode, errorCode ?? 'FILE_TREE_ERROR');
  }

  throw error;
}

function createGitignoreEntryFilter(
  projectRoot: string,
  gitignoreContent: string,
): FileTreeEntryFilter {
  const gitignore = ignore().add(gitignoreContent);

  return (
    entryPath,
    isDirectory,
    relativePath = path.relative(projectRoot, entryPath).split(path.sep).join('/'),
  ) => {
    if (!includeEntryByHardExclusions(entryPath, isDirectory)) return false;

    const matchPath = isDirectory ? `${relativePath}/` : relativePath;
    return !gitignore.ignores(matchPath);
  };
}

/**
 * Creates File Tree workflows for the module composition root and route tests.
 * Every filesystem, project, workspace, environment, and logging dependency is
 * required explicitly so this service has no machine-wide production defaults.
 */
export function createFileTreeService(dependencies: FileTreeServiceDependencies): FileTreeServices {
  const fileSystem = dependencies.fileSystem;
  const concurrencyLimit = Number.isFinite(dependencies.fileSystemConcurrency)
    && dependencies.fileSystemConcurrency > 0
    ? Math.floor(dependencies.fileSystemConcurrency)
    : 1;
  const { acquire, release } = createConcurrencyLimiter(concurrencyLimit);

  async function resolveProjectRoot(projectId: string): Promise<string> {
    const projectRoot = await dependencies.projects.getProjectPathById(projectId);
    if (!projectRoot) {
      throw createFileTreeError('Project not found', 404, 'PROJECT_NOT_FOUND');
    }
    return projectRoot;
  }

  /**
   * Streams one directory and keeps only the entries the tree will show.
   *
   * Entries are filtered and charged against the shared budget one at a time,
   * so a pathologically large directory stops the walk at the cap instead of
   * being read into memory in full first.
   */
  async function collectVisibleEntries(
    directoryPath: string,
    includeEntry: FileTreeEntryFilter,
    remainingEntries: { value: number },
  ): Promise<FileTreeDirectoryEntry[]> {
    const visibleEntries: FileTreeDirectoryEntry[] = [];

    await acquire();
    try {
      for await (const entry of fileSystem.openDirectory(directoryPath)) {
        const isDirectory = entry.isDirectory();
        if (!includeEntry(path.join(directoryPath, entry.name), isDirectory)) {
          continue;
        }

        // Charged after visibility filtering so ignored entries never consume
        // the budget. Every recursive branch shares one counter, so the cap
        // applies to the whole tree rather than per directory.
        if (remainingEntries.value <= 0) {
          throw createFileTreeError(
            `Project file tree exceeds the ${MAXIMUM_FILE_TREE_ENTRIES.toLocaleString()} entry limit. Choose a narrower project directory or add ignore rules.`,
            413,
            'FILE_TREE_TOO_LARGE',
          );
        }
        remainingEntries.value -= 1;
        visibleEntries.push(entry);
      }
    } catch (error) {
      // The entry cap is a caller-visible outcome, not an unreadable directory.
      if (error instanceof AppError) {
        throw error;
      }
      const errorCode = readErrorCode(error);
      if (errorCode !== 'EACCES' && errorCode !== 'EPERM') {
        dependencies.logger.error(`Error reading directory "${directoryPath}"`, error);
      }
      return [];
    } finally {
      release();
    }

    return visibleEntries;
  }

  async function describeEntry(
    itemPath: string,
    name: string,
    type: FileTreeNode['type'],
  ): Promise<FileTreeNode> {
    const item: FileTreeNode = {
      name,
      path: itemPath,
      type,
      size: 0,
      modified: null,
      permissions: '000',
      permissionsRwx: '---------',
    };

    try {
      await acquire();
      try {
        const stats = await fileSystem.lstat(itemPath);
        const ownerPermissions = (stats.mode >> 6) & 7;
        const groupPermissions = (stats.mode >> 3) & 7;
        const otherPermissions = stats.mode & 7;

        item.size = stats.size;
        item.modified = stats.mtime.toISOString();
        item.permissions = `${ownerPermissions}${groupPermissions}${otherPermissions}`;
        item.permissionsRwx = permissionBitsToRwx(ownerPermissions)
          + permissionBitsToRwx(groupPermissions)
          + permissionBitsToRwx(otherPermissions);
        if (stats.isSymbolicLink()) {
          item.isSymlink = true;
        }
      } finally {
        release();
      }
    } catch {
      // Metadata failures should not hide an otherwise readable tree entry.
    }

    return item;
  }

  /** Reads the project's `.gitignore`; without one, conventional build and cache folders are hidden instead. */
  async function loadGitignoreFilter(projectRoot: string): Promise<FileTreeEntryFilter> {
    try {
      const gitignoreContent = await fileSystem.readTextFile(path.join(projectRoot, '.gitignore'));
      return createGitignoreEntryFilter(projectRoot, gitignoreContent);
    } catch (error) {
      if (readErrorCode(error) !== 'ENOENT') {
        dependencies.logger.error(`Error reading .gitignore in "${projectRoot}"`, error);
      }
      return includeEntryByFallbackDirectoryNames;
    }
  }

  async function resolveExistingProjectRoot(projectId: string): Promise<string> {
    const projectRoot = await resolveProjectRoot(projectId);
    try {
      await fileSystem.access(projectRoot);
    } catch {
      throw createFileTreeError(`Project path not found: ${projectRoot}`, 404, 'PROJECT_PATH_NOT_FOUND');
    }
    return projectRoot;
  }

  async function buildFileTree(
    directoryPath: string,
    maximumDepth: number,
    currentDepth = 0,
    includeEntry: FileTreeEntryFilter = includeEntryByFallbackDirectoryNames,
    remainingEntries = { value: MAXIMUM_FILE_TREE_ENTRIES },
  ): Promise<FileTreeNode[]> {
    const visibleEntries = await collectVisibleEntries(directoryPath, includeEntry, remainingEntries);

    const items = await Promise.all(visibleEntries.map(async (entry): Promise<FileTreeNode> => {
      const itemPath = path.join(directoryPath, entry.name);
      const item = await describeEntry(itemPath, entry.name, entry.isDirectory() ? 'directory' : 'file');

      // Skip recursing into pseudo-filesystems and other system-critical
      // directories (e.g. /proc, /sys) — they're never valid project roots,
      // and /proc in particular can contain thousands of virtual entries
      // that make traversal from a broad root (e.g. "/") pathologically slow.
      const isForbiddenSystemDir = FORBIDDEN_WORKSPACE_PATHS.includes(normalizeProjectPath(itemPath));

      if (entry.isDirectory() && currentDepth < maximumDepth && !isForbiddenSystemDir) {
        item.children = await buildFileTree(
          itemPath,
          maximumDepth,
          currentDepth + 1,
          includeEntry,
          remainingEntries,
        );
      }

      return item;
    }));

    return items.sort(compareTreeEntries);
  }

  /**
   * Resolves a directory the browser may list.
   *
   * The read-only roots (the system temp directory and the Claude projects
   * directory, see `READ_ONLY_ROOTS` in shared/utils) are browsable but never
   * writable, so they are checked before the workspace policy rejects them.
   * `createWorkspaceFolder` deliberately does not do this, which is what keeps
   * them read-only.
   */
  async function resolveBrowsablePath(targetPath: string): Promise<string> {
    const readOnlyPath = await dependencies.workspace.resolveReadOnlyRootPath(targetPath);
    if (readOnlyPath) {
      return readOnlyPath;
    }

    const validation = await dependencies.workspace.validatePath(targetPath);
    if (!validation.valid) {
      throw createFileTreeError(validation.error ?? 'Path is outside the workspace root', 403, 'INVALID_WORKSPACE_PATH');
    }

    return validation.resolvedPath || targetPath;
  }

  /**
   * Resolves a path the viewer is allowed to read.
   *
   * A file reference in a transcript is normally inside the project, but a
   * background command's log lives in the system temp directory and a
   * background agent's output file is a link from there into the Claude
   * projects directory, and the transcript quotes those paths verbatim. Those
   * resolve through the read-only root policy instead of the project root.
   *
   * The agent may also point at a file in another folder of the workspace, the
   * same tree `browseWorkspace` lists, so anything under the workspace root is
   * readable too. Symlinks are resolved before that comparison. The writing
   * endpoints keep using `resolvePathInsideProject` alone, so nothing outside
   * the project can be changed.
   *
   * With `readAnywhere` any other file on this machine is readable as well: the
   * owner's projects and what an agent makes for them need not lie under the
   * workspace root, which on Windows is often on another drive.
   */
  async function resolveReadablePath(projectRoot: string, targetPath: string, readAnywhere: boolean): Promise<string> {
    if (path.isAbsolute(targetPath)) {
      const readOnlyPath = await dependencies.workspace.resolveReadOnlyRootPath(targetPath);
      if (readOnlyPath) {
        return readOnlyPath;
      }

      const workspacePath = await resolvePathUnderRoots(targetPath, [dependencies.workspace.rootPath]);
      if (workspacePath) {
        return workspacePath;
      }

      if (readAnywhere && isLocalPath(targetPath)) {
        return resolveExistingFile(path.resolve(targetPath));
      }
    }

    return resolvePathInsideProject(projectRoot, targetPath);
  }

  async function resolveExistingFile(filePath: string): Promise<string> {
    try {
      const stats = await fileSystem.stat(filePath);
      if (!stats.isFile()) {
        throw createFileTreeError('Path is not a file', 400, 'NOT_A_FILE');
      }
      return filePath;
    } catch (error) {
      return mapFileSystemError(error, {
        ENOENT: { message: 'File not found', statusCode: 404 },
        ENOTDIR: { message: 'File not found', statusCode: 404 },
        EACCES: { message: 'Permission denied', statusCode: 403 },
        EPERM: { message: 'Permission denied', statusCode: 403 },
      });
    }
  }

  /**
   * Resolves a path a member may read: inside the project only. The lexical
   * check alone would follow a link planted in the project to anywhere, so an
   * existing path is resolved and compared again. A path that does not exist
   * is returned as is, for the read itself to report as not found.
   */
  async function resolveConfinedReadablePath(projectRoot: string, targetPath: string): Promise<string> {
    const lexicalPath = resolvePathInsideProject(projectRoot, targetPath);
    let realPath: string;
    try {
      realPath = await fileSystem.realpath(lexicalPath);
    } catch {
      return lexicalPath;
    }

    const confinedPath = await resolvePathUnderRoots(realPath, [projectRoot]);
    if (!confinedPath) {
      throw createFileTreeError('Path must be under project root', 403, 'PATH_OUTSIDE_PROJECT');
    }
    return confinedPath;
  }

  function resolveRequestedReadPath(
    projectRoot: string,
    targetPath: string,
    options: FileTreeReadOptions | undefined,
  ): Promise<string> {
    return options?.confineToProject
      ? resolveConfinedReadablePath(projectRoot, targetPath)
      : resolveReadablePath(projectRoot, targetPath, options?.readAnywhere === true);
  }

  async function cleanupTemporaryFiles(files: FileTreeUploadedFile[]): Promise<void> {
    await Promise.all(files.map(async (file) => {
      try {
        await fileSystem.unlink(file.temporaryPath);
      } catch {
        // A successfully moved file no longer has a temporary source to clean.
      }
    }));
  }

  return {
    async browseWorkspace(inputPath) {
      const requestedPath = inputPath
        ? expandWorkspacePath(dependencies.workspace.rootPath, inputPath)
        : dependencies.workspace.rootPath;
      const targetPath = path.resolve(requestedPath);
      const resolvedPath = await resolveBrowsablePath(targetPath);

      try {
        await fileSystem.access(resolvedPath);
        const stats = await fileSystem.stat(resolvedPath);
        if (!stats.isDirectory()) {
          throw createFileTreeError('Path is not a directory', 400, 'NOT_A_DIRECTORY');
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw createFileTreeError('Directory not accessible', 404, 'DIRECTORY_NOT_ACCESSIBLE');
      }

      const fileTree = await buildFileTree(resolvedPath, 0);
      const directories = fileTree
        .filter((item) => item.type === 'directory')
        .map((item) => ({ path: item.path, name: item.name, type: 'directory' as const }))
        .sort((left, right) => {
          const leftHidden = left.name.startsWith('.');
          const rightHidden = right.name.startsWith('.');
          if (leftHidden && !rightHidden) return 1;
          if (!leftHidden && rightHidden) return -1;
          return left.name.localeCompare(right.name);
        });

      let resolvedWorkspaceRoot = dependencies.workspace.rootPath;
      try {
        resolvedWorkspaceRoot = await fileSystem.realpath(dependencies.workspace.rootPath);
      } catch {
        // The configured workspace root remains the comparison fallback.
      }

      const suggestions = resolvedPath === resolvedWorkspaceRoot
        ? [
            ...directories.filter((directory) => COMMON_WORKSPACE_DIRECTORY_NAMES.includes(directory.name)),
            ...directories.filter((directory) => !COMMON_WORKSPACE_DIRECTORY_NAMES.includes(directory.name)),
          ]
        : directories;

      return { path: resolvedPath, suggestions };
    },

    async createWorkspaceFolder(folderPath) {
      const expandedPath = expandWorkspacePath(dependencies.workspace.rootPath, folderPath);
      const resolvedInput = path.resolve(expandedPath);
      const validation = await dependencies.workspace.validatePath(resolvedInput);
      if (!validation.valid) {
        throw createFileTreeError(validation.error ?? 'Path is outside the workspace root', 403, 'INVALID_WORKSPACE_PATH');
      }

      const targetPath = validation.resolvedPath || resolvedInput;
      try {
        await fileSystem.access(path.dirname(targetPath));
      } catch {
        throw createFileTreeError('Parent directory does not exist', 404, 'PARENT_DIRECTORY_NOT_FOUND');
      }

      try {
        await fileSystem.access(targetPath);
        throw createFileTreeError('Folder already exists', 409, 'FOLDER_ALREADY_EXISTS');
      } catch (error) {
        if (error instanceof AppError) throw error;
      }

      try {
        await fileSystem.makeDirectory(targetPath, false);
      } catch (error) {
        mapFileSystemError(error, {
          EEXIST: { message: 'Folder already exists', statusCode: 409 },
        });
      }

      return { success: true, path: targetPath };
    },

    async readTextFile(projectId, filePath, options) {
      const projectRoot = await resolveProjectRoot(projectId);
      const resolvedPath = await resolveRequestedReadPath(projectRoot, filePath, options);
      try {
        const content = await fileSystem.readTextFile(resolvedPath);
        return { content, path: resolvedPath };
      } catch (error) {
        mapFileSystemError(error, {
          ENOENT: { message: 'File not found', statusCode: 404 },
          EACCES: { message: 'Permission denied', statusCode: 403 },
          EISDIR: { message: 'Path is a directory, not a file', statusCode: 400 },
        });
      }
    },

    async openFile(projectId, filePath, options) {
      const projectRoot = await resolveProjectRoot(projectId);
      const resolvedPath = await resolveRequestedReadPath(projectRoot, filePath, options);
      try {
        await fileSystem.access(resolvedPath);
      } catch {
        throw createFileTreeError('File not found', 404, 'FILE_NOT_FOUND');
      }

      return {
        contentType: dependencies.resolveMimeType(resolvedPath),
        stream: fileSystem.createReadStream(resolvedPath),
      };
    },

    async saveTextFile(projectId, filePath, content) {
      const projectRoot = await resolveProjectRoot(projectId);
      const resolvedPath = resolvePathInsideProject(projectRoot, filePath);
      try {
        await fileSystem.writeTextFile(resolvedPath, content);
      } catch (error) {
        mapFileSystemError(error, {
          ENOENT: { message: 'File or directory not found', statusCode: 404 },
          EACCES: { message: 'Permission denied', statusCode: 403 },
        });
      }

      return { success: true, path: resolvedPath, message: 'File saved successfully' };
    },

    async listProjectFiles(projectId, options) {
      const projectRoot = await resolveExistingProjectRoot(projectId);
      const includeEntry = options?.respectGitignore
        ? await loadGitignoreFilter(projectRoot)
        : includeEntryByFallbackDirectoryNames;
      return buildFileTree(projectRoot, 10, 0, includeEntry);
    },

    async listProjectDirectory(projectId, directoryPath) {
      const projectRoot = await resolveExistingProjectRoot(projectId);
      let targetPath = projectRoot;
      if (directoryPath !== null) {
        // The check follows links, the listing keeps the path as asked for:
        // the browser knows each folder by the path it was listed under.
        await resolveConfinedReadablePath(projectRoot, directoryPath);
        targetPath = resolvePathInsideProject(projectRoot, directoryPath);
      }
      const includeEntry = await loadGitignoreFilter(projectRoot);
      const segments = path.relative(projectRoot, targetPath).split(path.sep).filter(Boolean);
      // Everything inside an ignored folder is ignored, whatever its own name.
      const isInsideIgnored = segments.some((_, index) => {
        const ancestorPath = segments.slice(0, index + 1).join('/');
        return !includeEntry(ancestorPath, true, ancestorPath);
      });

      const found: Array<{ name: string; type: FileTreeNode['type']; isIgnored: boolean }> = [];
      let truncated = false;
      await acquire();
      try {
        for await (const entry of fileSystem.openDirectory(targetPath)) {
          const isDirectory = entry.isDirectory();
          if (isDirectory && VERSION_CONTROL_DIRECTORY_NAMES.has(entry.name)) {
            continue;
          }
          if (found.length >= MAXIMUM_DIRECTORY_NAMES_READ) {
            truncated = true;
            break;
          }
          const relativePath = [...segments, entry.name].join('/');
          found.push({
            name: entry.name,
            type: isDirectory ? 'directory' : 'file',
            isIgnored: isInsideIgnored || !includeEntry(relativePath, isDirectory, relativePath),
          });
        }
      } catch (error) {
        mapFileSystemError(error, {
          ENOENT: { message: 'Folder not found', statusCode: 404 },
          ENOTDIR: { message: 'Path is not a directory', statusCode: 400 },
          EACCES: { message: 'Permission denied', statusCode: 403 },
          EPERM: { message: 'Permission denied', statusCode: 403 },
        });
      } finally {
        release();
      }

      found.sort(compareTreeEntries);
      const shown = found.slice(0, MAXIMUM_DIRECTORY_ENTRIES);
      return {
        entries: await Promise.all(
          shown.map(async ({ name, type, isIgnored }) => ({
            ...await describeEntry(path.join(targetPath, name), name, type),
            ...(isIgnored ? { isIgnored } : {}),
          })),
        ),
        truncated: truncated || shown.length < found.length,
      };
    },

    async searchProjectFiles(projectId, { query, filesOnly, limit, signal }) {
      const projectRoot = await resolveExistingProjectRoot(projectId);
      const includeEntry = await loadGitignoreFilter(projectRoot);
      const wanted = query.trim().replace(/\\/g, '/').toLowerCase();
      const deadline = Date.now() + SEARCH_TIME_LIMIT_MS;

      type Match = { name: string; type: FileTreeNode['type']; relativePath: string };
      const matchesByRank: Match[][] = Array.from({ length: SEARCH_RANK_COUNT }, () => []);
      let truncated = false;
      const isStopped = () => Boolean(signal?.aborted) || Date.now() > deadline;

      // One level at a time, so what is nearest to the root is found first and
      // the answer does not depend on which directory happened to be read first.
      let level = [''];
      while (level.length > 0 && !isStopped()) {
        const nextLevel: string[] = [];
        const levelMatches: Match[][] = matchesByRank.map(() => []);

        await Promise.all(level.map(async (relativeDirectory) => {
          await acquire();
          try {
            if (isStopped()) return;
            const directoryPath = path.join(projectRoot, relativeDirectory);
            for await (const entry of fileSystem.openDirectory(directoryPath)) {
              if (isStopped()) return;
              const isDirectory = entry.isDirectory();
              const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
              const rank = isDirectory && filesOnly ? null
                : wanted ? rankSearchMatch(entry.name, relativePath, wanted, filesOnly) : 0;
              // Ignore rules are slow to check, and most files do not match anyway.
              if (!isDirectory && rank === null) continue;
              if (!includeEntry(relativePath, isDirectory, relativePath)) continue;

              if (isDirectory && !FORBIDDEN_WORKSPACE_PATHS.includes(
                normalizeProjectPath(path.join(directoryPath, entry.name)),
              )) {
                nextLevel.push(relativePath);
              }
              if (rank !== null) {
                levelMatches[rank].push({
                  name: entry.name,
                  type: isDirectory ? 'directory' : 'file',
                  relativePath,
                });
              }
            }
          } catch {
            // A folder that cannot be read has nothing to offer; the search goes on.
          } finally {
            release();
          }
        }));

        levelMatches.forEach((matches, rank) => {
          matches.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
          matchesByRank[rank].push(...matches.slice(0, limit + 1 - matchesByRank[rank].length));
        });
        level = nextLevel;

        // Nothing deeper can rank above a full set of best matches.
        if (matchesByRank[0].length > limit) break;
      }

      if (level.length > 0) truncated = true;
      const matches = matchesByRank.flat();
      const entries: FileTreeSearchResult['entries'] = await Promise.all(
        (signal?.aborted ? [] : matches.slice(0, limit)).map(async (match) => ({
          ...await describeEntry(path.join(projectRoot, match.relativePath), match.name, match.type),
          relativePath: match.relativePath,
        })),
      );
      return { entries, truncated: truncated || matches.length > limit };
    },

    async createEntry(input) {
      validateFilename(input.name);
      const projectRoot = await resolveProjectRoot(input.projectId);
      const targetPath = input.parentPath
        ? path.join(input.parentPath, input.name)
        : input.name;
      const resolvedPath = resolvePathInsideProject(projectRoot, targetPath);

      try {
        await fileSystem.access(resolvedPath);
        throw createFileTreeError(
          `${input.type === 'file' ? 'File' : 'Directory'} already exists`,
          409,
          'FILE_TREE_ENTRY_EXISTS',
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
      }

      try {
        if (input.type === 'directory') {
          await fileSystem.makeDirectory(resolvedPath, false);
        } else {
          const parentDirectory = path.dirname(resolvedPath);
          try {
            await fileSystem.access(parentDirectory);
          } catch {
            await fileSystem.makeDirectory(parentDirectory, true);
          }
          await fileSystem.writeTextFile(resolvedPath, '');
        }
      } catch (error) {
        mapFileSystemError(error, {
          EACCES: { message: 'Permission denied', statusCode: 403 },
          ENOENT: { message: 'Parent directory not found', statusCode: 404 },
        });
      }

      return {
        success: true,
        path: resolvedPath,
        name: input.name,
        type: input.type,
        message: `${input.type === 'file' ? 'File' : 'Directory'} created successfully`,
      };
    },

    async renameEntry(input) {
      validateFilename(input.newName);
      const projectRoot = await resolveProjectRoot(input.projectId);
      const resolvedOldPath = resolvePathInsideProject(projectRoot, input.oldPath);

      try {
        await fileSystem.access(resolvedOldPath);
      } catch {
        throw createFileTreeError('File or directory not found', 404, 'FILE_TREE_ENTRY_NOT_FOUND');
      }

      const resolvedNewPath = path.join(path.dirname(resolvedOldPath), input.newName);
      resolvePathInsideProject(projectRoot, resolvedNewPath);
      try {
        await fileSystem.access(resolvedNewPath);
        throw createFileTreeError(
          'A file or directory with this name already exists',
          409,
          'FILE_TREE_ENTRY_EXISTS',
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
      }

      try {
        await fileSystem.rename(resolvedOldPath, resolvedNewPath);
      } catch (error) {
        mapFileSystemError(error, {
          EACCES: { message: 'Permission denied', statusCode: 403 },
          ENOENT: { message: 'File or directory not found', statusCode: 404 },
          EXDEV: { message: 'Cannot move across different filesystems', statusCode: 400 },
        });
      }

      return {
        success: true,
        oldPath: resolvedOldPath,
        newPath: resolvedNewPath,
        newName: input.newName,
        message: 'Renamed successfully',
      };
    },

    async deleteEntry(input) {
      const projectRoot = await resolveProjectRoot(input.projectId);
      const resolvedPath = resolvePathInsideProject(projectRoot, input.targetPath);
      let stats;
      try {
        stats = await fileSystem.stat(resolvedPath);
      } catch {
        throw createFileTreeError('File or directory not found', 404, 'FILE_TREE_ENTRY_NOT_FOUND');
      }

      if (resolvedPath === path.resolve(projectRoot)) {
        throw createFileTreeError('Cannot delete project root directory', 403, 'PROJECT_ROOT_DELETE_FORBIDDEN');
      }

      try {
        if (stats.isDirectory()) {
          await fileSystem.removeDirectory(resolvedPath);
        } else {
          await fileSystem.unlink(resolvedPath);
        }
      } catch (error) {
        mapFileSystemError(error, {
          EACCES: { message: 'Permission denied', statusCode: 403 },
          ENOENT: { message: 'File or directory not found', statusCode: 404 },
          ENOTEMPTY: { message: 'Directory is not empty', statusCode: 400 },
        });
      }

      const entryType = stats.isDirectory() ? 'directory' as const : 'file' as const;
      return {
        success: true,
        path: resolvedPath,
        type: entryType,
        message: 'Deleted successfully',
      };
    },

    async storeUploadedFiles(input) {
      if (input.files.length === 0) {
        throw createFileTreeError('No files provided', 400, 'UPLOAD_FILES_REQUIRED');
      }

      try {
        const projectRoot = await resolveProjectRoot(input.projectId);
        const resolvedTargetDirectory = !input.targetPath
          || input.targetPath === '.'
          || input.targetPath === './'
          ? path.resolve(projectRoot)
          : resolvePathInsideProject(projectRoot, input.targetPath);

        try {
          await fileSystem.access(resolvedTargetDirectory);
        } catch {
          await fileSystem.makeDirectory(resolvedTargetDirectory, true);
        }

        const uploadedFiles: Array<{ name: string; path: string; size: number; mimeType: string }> = [];
        for (let fileIndex = 0; fileIndex < input.files.length; fileIndex += 1) {
          const file = input.files[fileIndex];
          const fileName = input.relativePaths[fileIndex] || file.originalName;
          const destinationPath = path.join(resolvedTargetDirectory, fileName);

          try {
            resolvePathInsideProject(projectRoot, destinationPath);
          } catch (error) {
            if (error instanceof AppError && error.statusCode === 403) {
              await cleanupTemporaryFiles([file]);
              continue;
            }
            throw error;
          }

          const parentDirectory = path.dirname(destinationPath);
          try {
            await fileSystem.access(parentDirectory);
          } catch {
            await fileSystem.makeDirectory(parentDirectory, true);
          }

          await fileSystem.copyFile(file.temporaryPath, destinationPath);
          await fileSystem.unlink(file.temporaryPath);
          uploadedFiles.push({
            name: fileName,
            path: destinationPath,
            size: file.size,
            mimeType: file.mimeType,
          });
        }

        return {
          success: true,
          files: uploadedFiles,
          uploadedCount: uploadedFiles.length,
          requestedFileCount: input.requestedFileCount,
          targetPath: resolvedTargetDirectory,
          message: `Uploaded ${uploadedFiles.length} ${uploadedFiles.length === 1 ? 'file' : 'files'} successfully`,
        };
      } catch (error) {
        await cleanupTemporaryFiles(input.files);
        if (readErrorCode(error) === 'EACCES') {
          throw createFileTreeError('Permission denied', 403, 'EACCES');
        }
        if (error instanceof AppError) throw error;
        dependencies.logger.error(`Error uploading files: ${readErrorMessage(error)}`, error);
        throw error;
      }
    },
  };
}
