import { ShieldOff } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { toServerTimeMs } from '@/shared/serverClock';
import { Button } from '@/shared/ui';

const CLOCK_REFRESH_MS = 15_000;

/** Rendered by AssistantPage while the assistant acts without asking, so nobody forgets that it does. */
export default function AssistantPauseBar() {
  const { state, connected, resumeAsking } = useAssistant();
  const until = state?.askPausedUntil ?? null;
  // Moves the remaining minutes on; the server only says when it ends.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) {
      return undefined;
    }
    const timer = setInterval(() => setNow(Date.now()), CLOCK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [until]);

  if (until === null) {
    return null;
  }
  // The clock here may have stopped before the pause began, hence the upper limit.
  const minutes = Math.min(30, Math.max(1, Math.ceil((until - toServerTimeMs(now)) / 60_000)));
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/50 bg-amber-500/10 px-4 py-2">
      <ShieldOff className="h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm">{`Trợ lý tự làm, không hỏi · còn ${minutes} phút`}</p>
      <Button variant="outline" size="sm" className="h-11 sm:h-9" disabled={!connected} onClick={resumeAsking}>Hỏi lại ngay</Button>
    </div>
  );
}
