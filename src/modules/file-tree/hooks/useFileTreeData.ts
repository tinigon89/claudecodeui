import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { FileTreeListing, FileTreeNode, Project } from '@/shared/types';

/** What is known about one opened folder. `entries` stay while it is read again. */
type DirectoryState = {
  entries: FileTreeNode[] | null;
  truncated: boolean;
  loading: boolean;
  error: string | null;
};

type UseFileTreeDataResult = {
  files: FileTreeNode[];
  truncated: boolean;
  // Nothing to show yet, as opposed to `loading`, which includes a refresh.
  isFirstLoad: boolean;
  loading: boolean;
  error: string | null;
  attachChildren: (nodes: FileTreeNode[]) => FileTreeNode[];
  loadDirectory: (directoryPath: string) => Promise<FileTreeNode[] | null>;
  loadOpenDirectories: (nodes: FileTreeNode[], openPaths: Set<string>) => void;
  refreshDirectories: (nodes: FileTreeNode[], openPaths: Set<string>) => void;
};

/** Key of the project root, which has no path of its own in the tree. */
export const ROOT_DIRECTORY = '';

const DEFAULT_LOAD_ERROR = 'Unable to load the file tree for this project.';

// The API reports refusals as { error: message }. Surfacing that message tells
// the user why the tree is missing instead of leaving them with an unexplained
// empty tree.
function readResponseErrorMessage(responseBody: string): string | null {
  try {
    const parsedBody = JSON.parse(responseBody) as unknown;
    const message = typeof parsedBody === 'object' && parsedBody !== null && 'error' in parsedBody
      ? (parsedBody as { error: unknown }).error
      : null;
    return typeof message === 'string' && message.trim() ? message : null;
  } catch {
    return null;
  }
}

function attachLoadedChildren(
  nodes: FileTreeNode[],
  directories: ReadonlyMap<string, DirectoryState>,
): FileTreeNode[] {
  return nodes.map((node) => {
    if (node.type !== 'directory') {
      return node;
    }
    // A search result already carries the children that match.
    if (node.children) {
      return { ...node, children: attachLoadedChildren(node.children, directories) };
    }
    const directory = directories.get(node.path);
    if (!directory) {
      return node;
    }
    return {
      ...node,
      children: attachLoadedChildren(directory.entries ?? [], directories),
      childrenLoading: directory.loading && !directory.entries,
      childrenError: directory.error,
      childrenTruncated: directory.truncated,
    };
  });
}

/** Folders that are open and whose own parents are open too, i.e. what is on screen. */
function collectVisibleOpenDirectories(nodes: FileTreeNode[], openPaths: Set<string>): FileTreeNode[] {
  return nodes.flatMap((node) => (
    node.type === 'directory' && openPaths.has(node.path)
      ? [node, ...collectVisibleOpenDirectories(node.children ?? [], openPaths)]
      : []
  ));
}

/**
 * Loads the project's files one folder at a time: the root at first, any other
 * folder when it is opened. Used by FileTree.
 */
export function useFileTreeData(selectedProject: Project | null): UseFileTreeDataResult {
  // File-tree requests use the DB projectId; the backend resolves it to the
  // project's absolute path through the projects table.
  const projectId = selectedProject?.projectId;
  // Every folder read so far, by path; the tree on screen is put together from these.
  const [directories, setDirectories] = useState<ReadonlyMap<string, DirectoryState>>(() => new Map());
  // The request in flight for each folder. A newer one replaces it, so an older
  // answer never overwrites a newer one.
  const requestsRef = useRef(new Map<string, AbortController>());

  const loadDirectory = useCallback(async (directoryPath: string): Promise<FileTreeNode[] | null> => {
    if (!projectId) {
      return null;
    }

    const requests = requestsRef.current;
    requests.get(directoryPath)?.abort();
    const request = new AbortController();
    requests.set(directoryPath, request);

    const update = (change: Partial<DirectoryState>) => {
      setDirectories((previous) => {
        const current = previous.get(directoryPath)
          ?? { entries: null, truncated: false, loading: false, error: null };
        return new Map(previous).set(directoryPath, { ...current, ...change });
      });
    };
    const finish = (change: Partial<DirectoryState>) => {
      requests.delete(directoryPath);
      update({ loading: false, ...change });
    };

    update({ loading: true });
    try {
      const response = await api.listDirectory(projectId, directoryPath || null, { signal: request.signal });
      if (!response.ok) {
        const errorText = await response.text();
        if (request.signal.aborted) return null;
        console.error('File fetch failed:', response.status, errorText);
        finish({ entries: null, error: readResponseErrorMessage(errorText) ?? DEFAULT_LOAD_ERROR });
        return null;
      }

      const listing = (await response.json()) as FileTreeListing;
      if (request.signal.aborted) return null;
      finish({ entries: listing.entries, truncated: listing.truncated, error: null });
      return listing.entries;
    } catch (error) {
      if (request.signal.aborted) return null;
      console.error('Error fetching files:', error);
      finish({ entries: null, error: DEFAULT_LOAD_ERROR });
      return null;
    }
  }, [projectId]);

  useEffect(() => {
    const requests = requestsRef.current;
    setDirectories(new Map());
    void loadDirectory(ROOT_DIRECTORY);

    return () => {
      requests.forEach((request) => request.abort());
      requests.clear();
    };
  }, [loadDirectory]);

  const attachChildren = useCallback(
    (nodes: FileTreeNode[]) => attachLoadedChildren(nodes, directories),
    [directories],
  );

  // A folder can be open without having been read: its parent was closed when
  // the tree was refreshed, or the project was left and is now back.
  const loadOpenDirectories = useCallback((nodes: FileTreeNode[], openPaths: Set<string>) => {
    collectVisibleOpenDirectories(nodes, openPaths).forEach((node) => {
      if (!node.children && !requestsRef.current.has(node.path)) {
        void loadDirectory(node.path);
      }
    });
  }, [loadDirectory]);

  const refreshDirectories = useCallback((nodes: FileTreeNode[], openPaths: Set<string>) => {
    const visiblePaths = new Set([
      ROOT_DIRECTORY,
      ...collectVisibleOpenDirectories(nodes, openPaths).map((node) => node.path),
    ]);
    // What is out of sight is dropped and read again when it is next opened.
    setDirectories((previous) => new Map([...previous].filter(([path]) => visiblePaths.has(path))));
    visiblePaths.forEach((path) => void loadDirectory(path));
  }, [loadDirectory]);

  const root = directories.get(ROOT_DIRECTORY);
  const files = useMemo(() => attachChildren(root?.entries ?? []), [attachChildren, root?.entries]);

  return {
    files,
    truncated: root?.truncated ?? false,
    isFirstLoad: Boolean(projectId) && !root?.entries && !root?.error,
    loading: root?.loading ?? false,
    error: root?.error ?? null,
    attachChildren,
    loadDirectory,
    loadOpenDirectories,
    refreshDirectories,
  };
}
