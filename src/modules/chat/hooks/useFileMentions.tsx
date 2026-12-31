import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, KeyboardEvent, RefObject, SetStateAction } from 'react';

import { api } from '@/shared/api';
import { escapeRegExp } from '@/modules/chat/utils/chatFormatting';
import type { FileTreeSearchResult, Project } from '@/shared/types';

export type MentionableFile = {
  name: string;
  path: string;
  relativePath?: string;
};

type UseFileMentionsOptions = {
  selectedProject: Project | null;
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  textareaRef: RefObject<HTMLTextAreaElement>;
};

const MAXIMUM_SHOWN_FILES = 10;
// More than are shown, so that typing on narrows the list at once while the
// next search is still on its way.
const SEARCH_LIMIT = 50;
const TYPING_PAUSE_MS = 120;

// True when both lists hold the same files in the same order.
const haveSameFiles = (left: MentionableFile[], right: MentionableFile[]) =>
  left.length === right.length &&
  left.every(
    (file, index) => file.path === right[index].path && file.relativePath === right[index].relativePath,
  );

export function useFileMentions({ selectedProject, input, setInput, textareaRef }: UseFileMentionsOptions) {
  const projectId = selectedProject?.projectId;
  // The latest search answer. Kept until the next one, so the list does not blink.
  const [foundFiles, setFoundFiles] = useState<MentionableFile[]>([]);
  const [fileMentions, setFileMentions] = useState<string[]>([]);
  // What is typed after the `@`; null while no `@` is being completed, or after Escape.
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [selectedFileIndex, setSelectedFileIndex] = useState(-1);
  const [cursorPosition, setCursorPosition] = useState(0);
  const [atSymbolPosition, setAtSymbolPosition] = useState(-1);
  const showFileDropdown = mentionQuery !== null;

  useEffect(() => {
    setFoundFiles([]);
  }, [projectId]);

  // Files are searched for on the server as the query is typed, so a file made a
  // moment ago (an upload, an agent edit, a git checkout) is found, and nothing
  // is loaded for a chat that never uses `@`. A newer query, Escape or another
  // project aborts the search, so an older answer never overwrites a newer one.
  useEffect(() => {
    if (mentionQuery === null || !projectId) {
      return undefined;
    }

    const abortController = new AbortController();
    const search = async () => {
      try {
        const response = await api.searchFiles(
          projectId,
          { query: mentionQuery, filesOnly: true, limit: SEARCH_LIMIT },
          { signal: abortController.signal },
        );
        if (!response.ok) {
          return;
        }

        const { entries } = (await response.json()) as FileTreeSearchResult;
        if (abortController.signal.aborted) {
          return;
        }
        const nextFiles = entries.map((entry) => ({
          name: entry.name,
          path: entry.relativePath,
          relativePath: entry.path,
        }));
        // Keeping the same array when nothing changed keeps the highlighted row.
        setFoundFiles((previousFiles) => (haveSameFiles(previousFiles, nextFiles) ? previousFiles : nextFiles));
      } catch (error) {
        if (!abortController.signal.aborted) {
          console.error('Error searching files:', error);
        }
      }
    };

    const timer = setTimeout(() => void search(), mentionQuery ? TYPING_PAUSE_MS : 0);
    return () => {
      clearTimeout(timer);
      abortController.abort();
    };
  }, [mentionQuery, projectId]);

  useEffect(() => {
    const textBeforeCursor = input.slice(0, cursorPosition);
    const lastAtIndex = textBeforeCursor.lastIndexOf('@');
    const textAfterAt = textBeforeCursor.slice(lastAtIndex + 1);

    if (lastAtIndex === -1 || textAfterAt.includes(' ')) {
      setMentionQuery(null);
      setAtSymbolPosition(-1);
      return;
    }

    setAtSymbolPosition(lastAtIndex);
    setMentionQuery(textAfterAt);
  }, [input, cursorPosition]);

  // The answer may still be the one for a shorter query. Only what matches the
  // text as typed is offered, so Enter never inserts something else.
  const filteredFiles = useMemo(() => {
    if (mentionQuery === null) {
      return [];
    }
    const query = mentionQuery.toLowerCase();
    return foundFiles
      .filter((file) => file.path.toLowerCase().includes(query))
      .slice(0, MAXIMUM_SHOWN_FILES);
  }, [foundFiles, mentionQuery]);

  useEffect(() => {
    setSelectedFileIndex(-1);
  }, [filteredFiles]);

  const activeFileMentions = useMemo(() => {
    if (!input || fileMentions.length === 0) {
      return [];
    }
    return fileMentions.filter((path) => input.includes(path));
  }, [fileMentions, input]);

  const sortedFileMentions = useMemo(() => {
    if (activeFileMentions.length === 0) {
      return [];
    }
    const uniqueMentions = Array.from(new Set(activeFileMentions));
    return uniqueMentions.sort((mentionA, mentionB) => mentionB.length - mentionA.length);
  }, [activeFileMentions]);

  const fileMentionRegex = useMemo(() => {
    if (sortedFileMentions.length === 0) {
      return null;
    }
    const pattern = sortedFileMentions.map(escapeRegExp).join('|');
    return new RegExp(`(${pattern})`, 'g');
  }, [sortedFileMentions]);

  const fileMentionSet = useMemo(() => new Set(sortedFileMentions), [sortedFileMentions]);

  const renderInputWithMentions = useCallback(
    (text: string) => {
      if (!text) {
        return '';
      }
      if (!fileMentionRegex) {
        return text;
      }

      const parts = text.split(fileMentionRegex);
      return parts.map((part, index) =>
        fileMentionSet.has(part) ? (
          <span
            key={`mention-${index}`}
            className="-ml-0.5 rounded-md bg-blue-200/70 box-decoration-clone px-0.5 text-transparent dark:bg-blue-300/40"
          >
            {part}
          </span>
        ) : (
          <span key={`text-${index}`}>{part}</span>
        ),
      );
    },
    [fileMentionRegex, fileMentionSet],
  );

  const selectFile = useCallback(
    (file: MentionableFile) => {
      const textBeforeAt = input.slice(0, atSymbolPosition);
      const textAfterAtQuery = input.slice(atSymbolPosition);
      const spaceIndex = textAfterAtQuery.indexOf(' ');
      const textAfterQuery = spaceIndex !== -1 ? textAfterAtQuery.slice(spaceIndex) : '';

      const newInput = `${textBeforeAt}${file.path} ${textAfterQuery}`;
      const newCursorPosition = textBeforeAt.length + file.path.length + 1;

      if (textareaRef.current && !textareaRef.current.matches(':focus')) {
        textareaRef.current.focus();
      }

      setInput(newInput);
      setCursorPosition(newCursorPosition);
      setFileMentions((previousMentions) =>
        previousMentions.includes(file.path) ? previousMentions : [...previousMentions, file.path],
      );

      setMentionQuery(null);
      setAtSymbolPosition(-1);

      if (!textareaRef.current) {
        return;
      }

      requestAnimationFrame(() => {
        if (!textareaRef.current) {
          return;
        }
        textareaRef.current.setSelectionRange(newCursorPosition, newCursorPosition);
        if (!textareaRef.current.matches(':focus')) {
          textareaRef.current.focus();
        }
      });
    },
    [input, atSymbolPosition, textareaRef, setInput],
  );

  const handleFileMentionsKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!showFileDropdown) {
        return false;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        // The caret is still inside the `@` query; only typing on re-opens the list.
        setMentionQuery(null);
        return true;
      }

      if (filteredFiles.length === 0) {
        return false;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedFileIndex((previousIndex) =>
          previousIndex < filteredFiles.length - 1 ? previousIndex + 1 : 0,
        );
        return true;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedFileIndex((previousIndex) =>
          previousIndex > 0 ? previousIndex - 1 : filteredFiles.length - 1,
        );
        return true;
      }

      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault();
        if (selectedFileIndex >= 0) {
          selectFile(filteredFiles[selectedFileIndex]);
        } else if (filteredFiles.length > 0) {
          selectFile(filteredFiles[0]);
        }
        return true;
      }

      return false;
    },
    [showFileDropdown, filteredFiles, selectedFileIndex, selectFile],
  );

  return {
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    setCursorPosition,
    handleFileMentionsKeyDown,
  };
}
