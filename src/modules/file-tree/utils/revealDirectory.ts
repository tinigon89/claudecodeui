import type { FileTreeNode } from '@/shared/types';

// A reference written inside a chat message carries neither a canonical
// separator nor a canonical shape, so trailing slashes, `./` prefixes and
// Windows separators are levelled before anything is compared.
const normalizePath = (value: string): string =>
  value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

const isAbsolutePath = (value: string): boolean => /^(\/|[A-Za-z]:\/)/.test(value);

/**
 * The paths to expand, root first, so `reference` becomes visible in the file
 * tree; empty when the reference is not inside the project.
 *
 * Each level is read with `listDirectory` (`null` is the project root) and
 * looked up by name, rather than composed as a string: an in-chat reference is
 * usually relative (`decisions/`, as the model wrote it) while every node is
 * keyed by the absolute path the server built with its own platform separator.
 * Expansion stops at the last level actually present, so a folder hidden by
 * `.gitignore` still opens as far as the tree goes.
 */
export async function directoryRevealPaths(
  listDirectory: (path: string | null) => Promise<FileTreeNode[] | null>,
  projectPath: string,
  reference: string,
): Promise<string[]> {
  const root = normalizePath(projectPath);
  const target = normalizePath(reference);

  let relative = target;
  if (isAbsolutePath(target)) {
    if (!target.startsWith(`${root}/`)) {
      // Either the project root itself (nothing to expand) or a path outside
      // it — `/workspace/apple` must not be read as a child of `/workspace/app`.
      return [];
    }
    relative = target.slice(root.length + 1);
  }

  const paths: string[] = [];
  let parentPath: string | null = null;
  for (const segment of relative.split('/').filter(Boolean)) {
    const level: FileTreeNode[] | null = await listDirectory(parentPath);
    const directory = level?.find((node) => node.type === 'directory' && node.name === segment);
    if (!directory) {
      break;
    }
    paths.push(directory.path);
    parentPath = directory.path;
  }

  return paths;
}
