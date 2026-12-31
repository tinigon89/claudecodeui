import { useCallback, useEffect, useState } from 'react';

import { buildSearchTree } from '@/modules/file-tree/utils/fileTreeUtils';
import { api } from '@/shared/api';
import type { FileTreeNode, FileTreeSearchResult } from '@/shared/types';

type SearchOutcome = {
  tree: FileTreeNode[];
  matchCount: number;
  truncated: boolean;
  failed: boolean;
};

type UseFileTreeSearchResult = {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  // The matches with the folders that lead to them; null while not searching
  // or until the first answer is in.
  outcome: SearchOutcome | null;
  searching: boolean;
  repeatSearch: () => void;
};

const TYPING_PAUSE_MS = 200;

/** Searches the whole project on the server, since only opened folders are loaded here. Used by FileTree. */
export function useFileTreeSearch(projectId: string | undefined): UseFileTreeSearchResult {
  const [searchQuery, setSearchQuery] = useState('');
  // Kept while a further search runs, so the list does not blink at every letter.
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  // Drives the spinner in the search box.
  const [searching, setSearching] = useState(false);
  // Raised after a file was changed, to run the same search again.
  const [repeatCount, setRepeatCount] = useState(0);
  const query = searchQuery.trim();

  useEffect(() => {
    setOutcome(null);
  }, [projectId]);

  useEffect(() => {
    if (!query || !projectId) {
      setOutcome(null);
      setSearching(false);
      return undefined;
    }

    const request = new AbortController();
    const search = async () => {
      let next: SearchOutcome = { tree: [], matchCount: 0, truncated: false, failed: true };
      try {
        const response = await api.searchFiles(projectId, { query }, { signal: request.signal });
        if (response.ok) {
          const result = (await response.json()) as FileTreeSearchResult;
          next = {
            tree: buildSearchTree(result.entries),
            matchCount: result.entries.length,
            truncated: result.truncated,
            failed: false,
          };
        }
      } catch (error) {
        if (!request.signal.aborted) console.error('File search failed:', error);
      }
      if (request.signal.aborted) return;
      setOutcome(next);
      setSearching(false);
    };

    setSearching(true);
    const timer = setTimeout(() => void search(), TYPING_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [projectId, query, repeatCount]);

  const repeatSearch = useCallback(() => setRepeatCount((count) => count + 1), []);

  return { searchQuery, setSearchQuery, outcome: query ? outcome : null, searching, repeatSearch };
}
