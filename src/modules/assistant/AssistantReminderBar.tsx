import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { formatClock, formatDay, startOfDay } from '@/modules/assistant/utils/agendaText';
import { Button } from '@/shared/ui';

const SNOOZE_MINUTES = 10;
/** The next reminder moves up under the finger; a second tap must not answer it. */
const PRESS_PAUSE_MS = 1000;
const CLOCK_REFRESH_MS = 30_000;

/** Rendered by ProjectMainRegion above every page and by AssistantPage under its header: what the user asked to be reminded of now. */
export default function AssistantReminderBar() {
  const { state, connected, finishReminder, snoozeReminder } = useAssistant();
  const ringing = state?.agenda?.reminders.filter((reminder) => reminder.ringingFor !== null) ?? [];
  // True for a moment after an answer.
  const [isPaused, setIsPaused] = useState(false);
  useEffect(() => {
    if (!isPaused) {
      return undefined;
    }
    const timer = setTimeout(() => setIsPaused(false), PRESS_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [isPaused]);

  // A reminder left alone overnight must say that it was for yesterday.
  const [now, setNow] = useState(() => Date.now());
  const isRinging = ringing.length > 0;
  useEffect(() => {
    if (!isRinging) {
      return undefined;
    }
    const readClock = () => setNow(Date.now());
    const first = setTimeout(readClock, 0);
    const timer = setInterval(readClock, CLOCK_REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [isRinging]);

  const answer = (send: () => void) => () => {
    setIsPaused(true);
    send();
  };

  return (
    // Always present, because screen readers announce only what changes inside a status.
    <div role="status" aria-label="Nhắc nhở" className="max-h-[40%] flex-shrink-0 overflow-y-auto">
      {ringing.map(({ id, text, ringingFor }) => {
        const isToday = startOfDay(ringingFor!) === startOfDay(now);
        return (
          <div key={id} className="flex flex-wrap items-center gap-2 border-b border-border/50 bg-primary/10 px-4 py-2">
            <Bell className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
            <p className="min-w-0 flex-1 basis-40 text-sm font-medium [overflow-wrap:anywhere]">
              {text}
              <span className="ml-2 whitespace-nowrap text-xs font-normal text-muted-foreground">
                {isToday ? formatClock(ringingFor!) : `${formatClock(ringingFor!)} · ${formatDay(ringingFor!, now)}`}
              </span>
            </p>
            <div className="flex gap-2">
              <Button size="sm" className="h-11 sm:h-9" disabled={!connected || isPaused} onClick={answer(() => finishReminder(id))}>Xong</Button>
              <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-9"
                disabled={!connected || isPaused}
                onClick={answer(() => snoozeReminder(id, SNOOZE_MINUTES))}
              >
                {`Nhắc lại sau ${SNOOZE_MINUTES} phút`}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
