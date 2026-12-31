import type { TFunction } from 'i18next';

import type { FileTreeNode, FileTreeSearchEntry } from '@/shared/types';

const IMAGE_FILE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'ico',
  'bmp',
]);

/**
 * Arranges search matches as a tree, with the folders that lead to them. A
 * matching folder without matches inside it has no `children`, so opening it
 * loads it like any other folder.
 */
export function buildSearchTree(entries: FileTreeSearchEntry[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];
  const nodes = new Map<string, FileTreeNode>();

  const addNode = (relativePath: string, node: FileTreeNode): FileTreeNode => {
    const known = nodes.get(relativePath);
    if (known) {
      return Object.assign(known, node);
    }
    nodes.set(relativePath, node);

    const parentEnd = relativePath.lastIndexOf('/');
    if (parentEnd === -1) {
      root.push(node);
      return node;
    }
    const parentPath = relativePath.slice(0, parentEnd);
    const parent = nodes.get(parentPath) ?? addNode(parentPath, {
      type: 'directory',
      name: parentPath.slice(parentPath.lastIndexOf('/') + 1),
      // Both paths end alike, whatever separator the server uses.
      path: node.path.slice(0, node.path.length - (relativePath.length - parentEnd)),
    });
    (parent.children ??= []).push(node);
    return node;
  };

  entries.forEach(({ relativePath, ...node }) => addNode(relativePath, node as FileTreeNode));

  const sort = (level: FileTreeNode[]) => {
    level.sort((left, right) => (
      left.type === right.type ? left.name.localeCompare(right.name) : left.type === 'directory' ? -1 : 1
    ));
    level.forEach((node) => node.children && sort(node.children));
  };
  sort(root);
  return root;
}

// During search we auto-expand every directory present in the filtered subtree.
export function collectExpandedDirectoryPaths(items: FileTreeNode[]): string[] {
  const paths: string[] = [];

  const visit = (nodes: FileTreeNode[]) => {
    nodes.forEach((node) => {
      if (node.type === 'directory' && node.children && node.children.length > 0) {
        paths.push(node.path);
        visit(node.children);
      }
    });
  };

  visit(items);
  return paths;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes === 0) {
    return '0 B';
  }

  const base = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const index = Math.floor(Math.log(bytes) / Math.log(base));

  return `${(bytes / Math.pow(base, index)).toFixed(1).replace(/\.0$/, '')} ${sizes[index]}`;
}

export function formatRelativeTime(date: string | undefined, t: TFunction): string {
  if (!date) {
    return '-';
  }

  const now = new Date();
  const past = new Date(date);
  const diffInSeconds = Math.floor((now.getTime() - past.getTime()) / 1000);

  if (diffInSeconds < 60) {
    return t('fileTree.justNow');
  }

  if (diffInSeconds < 3600) {
    return t('fileTree.minAgo', { count: Math.floor(diffInSeconds / 60) });
  }

  if (diffInSeconds < 86400) {
    return t('fileTree.hoursAgo', { count: Math.floor(diffInSeconds / 3600) });
  }

  if (diffInSeconds < 2592000) {
    return t('fileTree.daysAgo', { count: Math.floor(diffInSeconds / 86400) });
  }

  return past.toLocaleDateString();
}

export function isImageFile(filename: string): boolean {
  const extension = filename.split('.').pop()?.toLowerCase();
  return Boolean(extension && IMAGE_FILE_EXTENSIONS.has(extension));
}

