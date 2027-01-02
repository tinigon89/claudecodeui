import { useEffect, useState } from 'react';

import { useIsMember } from '@/modules/auth';
import { api } from '@/shared/api';
import type { LLMProvider } from '@/shared/types';

/** The other program that has the session open; mirrors `SessionOpenElsewhere` of the server. */
export type OpenElsewhere = {
  program: 'editor' | 'terminal' | 'other';
  name: string | null;
  isWorking: boolean;
};

const CHECK_INTERVAL_MS = 10_000;

/** Used by OpenElsewhereNotice: asks now and then, while the page is in view, whether the session is open in another program too. */
export function useOpenElsewhere(sessionId: string | null, provider: LLMProvider): OpenElsewhere | null {
  const isMember = useIsMember();
  // With its session, so that the answer for one chat never shows in the next.
  const [answer, setAnswer] = useState<{ sessionId: string; openIn: OpenElsewhere | null } | null>(null);
  // Only Claude keeps a record of this, and it is the owner's programs it is about.
  const checkedId = provider === 'claude' && !isMember ? sessionId : null;

  useEffect(() => {
    if (!checkedId) {
      return undefined;
    }
    const request = new AbortController();
    const check = async () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      try {
        const response = await api.sessionOpenElsewhere(checkedId, { signal: request.signal });
        if (response.ok) {
          setAnswer({ sessionId: checkedId, openIn: (await response.json()).data ?? null });
        }
      } catch {
        // Offline, or the chat was left: the last answer stands until the next one.
      }
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_INTERVAL_MS);
    const handleVisibility = () => void check();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      request.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [checkedId]);

  return answer && answer.sessionId === checkedId ? answer.openIn : null;
}
