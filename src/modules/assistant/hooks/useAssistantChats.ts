import { useCallback, useEffect, useRef, useState } from 'react';

import { readSelectedAssistant, saveSelectedAssistant } from '@/modules/assistant/utils/assistantDevice';
import type { AssistantChat } from '@/shared/types';

const NO_CHATS: AssistantChat[] = [];

/** Used by AssistantProvider: which of the assistants this browser talks to, and which others have answered meanwhile. */
export function useAssistantChats(chats: AssistantChat[] = NO_CHATS, isPageOpen: boolean) {
  // By number, because the conversation with an assistant can be begun anew. Kept for the next page load.
  const [selectedNumber, setSelectedNumber] = useState(readSelectedAssistant);
  // Assistants that finished while the user looked elsewhere; their tab says so until it is opened.
  const [unseenNumbers, setUnseenNumbers] = useState<number[]>([]);
  /** The assistants there when another was asked for; the one that is not among them gets selected. */
  const numbersBeforeAddRef = useRef<number[] | null>(null);
  const runningRef = useRef(new Set<number>());

  const chat = chats.find(({ number }) => number === selectedNumber) ?? chats[0] ?? null;
  const shownNumber = isPageOpen ? chat?.number ?? null : null;

  const selectChat = useCallback((number: number) => {
    setSelectedNumber(number);
    saveSelectedAssistant(number);
  }, []);

  useEffect(() => {
    const added = numbersBeforeAddRef.current && chats.find(({ number }) => !numbersBeforeAddRef.current!.includes(number));
    if (added) {
      numbersBeforeAddRef.current = null;
      selectChat(added.number);
    }
  }, [chats, selectChat]);

  useEffect(() => {
    const wasRunning = runningRef.current;
    runningRef.current = new Set(chats.filter(({ isRunning }) => isRunning).map(({ number }) => number));
    setUnseenNumbers((unseen) => {
      const next = chats
        .filter(({ number, isRunning }) => !isRunning && number !== shownNumber && (unseen.includes(number) || wasRunning.has(number)))
        .map(({ number }) => number);
      return next.join() === unseen.join() ? unseen : next;
    });
  }, [chats, shownNumber]);

  return {
    chat,
    unseenNumbers,
    selectChat,
    /** To be called with the request for another assistant. */
    selectNextAdded: useCallback(() => {
      numbersBeforeAddRef.current = chats.map(({ number }) => number);
    }, [chats]),
  };
}
