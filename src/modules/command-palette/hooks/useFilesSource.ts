import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import { useApiSource } from '@/modules/command-palette/hooks/useApiSource';
import type { FileTreeSearchResult } from '@/shared/types';

export type FileResult = {
  path: string;
  name: string;
};

const MAX_FILES = 500;
const TYPING_PAUSE_MS = 150;

/** Files matching what is typed in the palette, searched on the server; without a query, those nearest to the project root. */
export function useFilesSource(projectId: string | undefined, search: string, enabled: boolean) {
  // Follows `search` once the typing pauses, so not every letter sends a request.
  const [query, setQuery] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), search ? TYPING_PAUSE_MS : 0);
    return () => clearTimeout(timer);
  }, [search]);

  return useApiSource<FileResult, FileTreeSearchResult>({
    enabled: enabled && !!projectId,
    deps: [projectId, query],
    fetcher: (signal) => api.searchFiles(projectId!, { query, filesOnly: true, limit: MAX_FILES }, { signal }),
    parse: (data) => (data.entries ?? []).map(({ path, name }) => ({ path, name })),
  });
}
